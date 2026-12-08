import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { receipts, receiptItems, zuordnungen } from '$lib/server/db/schema';
import { darf, KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { zielBonEntfernen } from './zielbon';

/**
 * R2a Eingang (Entwurf 2026-12-07-haushalte-r2a, „Eingang (beim Ziel)“, „Zurücknehmen“).
 *
 * Annehmen und Ablehnen entscheidet das Ziel (`eingangEntscheiden`: Besitzer, Verwalter),
 * Zuruecknehmen der Absender (`zuordnen`), solange im Ziel niemand angefasst hat. Alle drei
 * sperren die Zuordnungszeile FOR UPDATE: annehmen, zuruecknehmen und eine Kategorieaenderung
 * im Ziel (korrekturen.ts sperrt dieselbe Zeile) laufen so nacheinander, nie durcheinander.
 *
 * `d` nur fuer Tests (zurueckgerollte Transaktion).
 */
type Verbindung = typeof db;

/** Zuordnungen, an denen der Ziel-Bon noch haengt. */
const LAUFEND = ['offen', 'angenommen'] as const;

async function gesperrt(d: Verbindung, zuordnungId: string, seite: 'ziel' | 'absender', haushaltId: string) {
	const [z] = await d
		.select()
		.from(zuordnungen)
		.where(
			and(
				eq(zuordnungen.id, zuordnungId),
				seite === 'ziel' ? eq(zuordnungen.zielHouseholdId, haushaltId) : eq(zuordnungen.vonHouseholdId, haushaltId)
			)
		)
		.for('update');
	return z ?? null;
}

/** Eigenstaendig: der Absender-Bon liegt im Papierkorb oder ist weg — es gibt kein Zurueck mehr. */
const eigenstaendig = (z: typeof zuordnungen.$inferSelect) => z.eigenstaendigAm !== null || z.quelleReceiptId === null;

export async function eingangAnnehmen(
	k: Zugriffskontext,
	zuordnungId: string,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt' | 'schon-entschieden'> {
	if (!darf(k, 'eingangEntscheiden')) throw new KeineBerechtigung();
	return d.transaction(async (tx) => {
		const z = await gesperrt(tx as unknown as Verbindung, zuordnungId, 'ziel', k.haushaltId);
		if (!z) return 'unbekannt';
		if (z.status !== 'offen' || z.zielReceiptId === null) return 'schon-entschieden';
		const jetzt = new Date();
		await tx
			.update(receipts)
			.set({ status: 'confirmed', confirmedAt: jetzt, confirmedBy: k.nutzerId })
			.where(and(eq(receipts.id, z.zielReceiptId), eq(receipts.zuordnungId, z.id), eq(receipts.status, 'eingang')));
		// Wer annimmt, hat ihn gesehen: sonst stuende er danach als „neu von …“ wieder im Posteingang.
		await tx
			.update(zuordnungen)
			.set({ status: 'angenommen', angefasstAm: jetzt, gesehenAm: z.gesehenAm ?? jetzt })
			.where(eq(zuordnungen.id, z.id));
		return 'ok';
	});
}

/**
 * Ablehnen geht offen UND angenommen, auch nach dem Trennen (keine Verbindungspruefung): der
 * Ziel-Bon verschwindet, die Zeilen zaehlen wieder beim Absender (Zuordnung `abgelehnt`). Nur
 * ein eigenstaendiger Ziel-Bon laesst sich nicht mehr ablehnen.
 */
export async function eingangAblehnen(
	k: Zugriffskontext,
	zuordnungId: string,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt' | 'eigenstaendig'> {
	if (!darf(k, 'eingangEntscheiden')) throw new KeineBerechtigung();
	return d.transaction(async (tx) => {
		const z = await gesperrt(tx as unknown as Verbindung, zuordnungId, 'ziel', k.haushaltId);
		if (!z || !(LAUFEND as readonly string[]).includes(z.status)) return 'unbekannt';
		if (eigenstaendig(z)) return 'eigenstaendig';
		await zielBonEntfernen(tx, z.id);
		await tx.update(zuordnungen).set({ status: 'abgelehnt' }).where(eq(zuordnungen.id, z.id));
		return 'ok';
	});
}

/**
 * Der Absender holt zurueck, solange im Ziel niemand angefasst hat (angenommen oder Kategorie
 * geaendert; Ansehen zaehlt nicht). Die Vormerkung der Zeilen bleibt nicht stehen.
 */
export async function zuordnungZuruecknehmen(
	k: Zugriffskontext,
	zuordnungId: string,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt' | 'angefasst' | 'eigenstaendig'> {
	if (!darf(k, 'zuordnen')) throw new KeineBerechtigung();
	return d.transaction(async (tx) => {
		const z = await gesperrt(tx as unknown as Verbindung, zuordnungId, 'absender', k.haushaltId);
		if (!z || !(LAUFEND as readonly string[]).includes(z.status)) return 'unbekannt';
		if (z.angefasstAm !== null) return 'angefasst';
		if (eigenstaendig(z)) return 'eigenstaendig';
		await zielBonEntfernen(tx, z.id);
		await tx.update(zuordnungen).set({ status: 'zurueckgenommen' }).where(eq(zuordnungen.id, z.id));
		await tx.update(receiptItems).set({ fuerHouseholdId: null }).where(eq(receiptItems.zuordnungId, z.id));
		return 'ok';
	});
}

/**
 * Ein Ziel-Bon wurde im Ziel geoeffnet: der Hinweis „neu von …“ faellt weg. Kein Anfassen.
 * Nur das erste Mal, nur fuer den Ziel-Haushalt; ein Bon ohne Zuordnung bleibt unberuehrt.
 */
export async function zielBonGesehen(k: Zugriffskontext, bonId: string, d: Verbindung = db): Promise<void> {
	await d
		.update(zuordnungen)
		.set({ gesehenAm: new Date() })
		.where(and(eq(zuordnungen.zielReceiptId, bonId), eq(zuordnungen.zielHouseholdId, k.haushaltId), isNull(zuordnungen.gesehenAm)));
}

/**
 * Haengt der Ziel-Bon noch an seinem Absender (laufend und nicht eigenstaendig)? Dann gibt es
 * im Ziel kein Verwerfen — Loeschen im Ziel heisst Ablehnen (Entwurf, „Eingang“).
 */
export async function zielBonGebunden(d: Pick<Verbindung, 'select'>, zuordnungId: string | null | undefined): Promise<boolean> {
	if (!zuordnungId) return false;
	const [z] = await d
		.select({ id: zuordnungen.id })
		.from(zuordnungen)
		.where(
			and(
				eq(zuordnungen.id, zuordnungId),
				inArray(zuordnungen.status, [...LAUFEND]),
				isNull(zuordnungen.eigenstaendigAm),
				isNotNull(zuordnungen.quelleReceiptId)
			)
		);
	return z !== undefined;
}
