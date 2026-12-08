import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { households, haushaltVerbindungen, receipts, receiptItems, zuordnungen } from '$lib/server/db/schema';
import { stichwortSaeubern } from '$lib/server/haushalt/haushalt';
import { pgConstraint } from '$lib/server/db/fehler';
import { darf, KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { zielBonEntfernen } from './zielbon';

/**
 * R2a Verbindungen (Entwurf 2026-12-07-haushalte-r2a, „Verbinden“): zwei Haushalte, die
 * einander Positionen schicken duerfen. Anfrage per Stichwort, angenommen vom anderen
 * Haushalt; jede Seite stellt nur ihre EIGENEN Spalten ein (von* = anfragende, an* =
 * angefragte Seite). Vom anderen Haushalt sieht man nur den Namen.
 *
 * Alles hier verlangt `verbinden` (Besitzer, Verwalter) und wirft sonst `KeineBerechtigung`.
 * `d` nur fuer Tests (zurueckgerollte Transaktion).
 */
type Verbindung = typeof db;
export type EingangsModus = 'direkt' | 'fragen';

function pruefe(k: Zugriffskontext) {
	if (!darf(k, 'verbinden')) throw new KeineBerechtigung();
}

/** Beide Richtungen: ist dieser Haushalt eine Seite der Verbindung? */
const meineSeite = (householdId: string) =>
	or(eq(haushaltVerbindungen.vonHouseholdId, householdId), eq(haushaltVerbindungen.anHouseholdId, householdId));

export async function verbindungAnfragen(
	k: Zugriffskontext,
	stichwort: string,
	eingang: EingangsModus,
	preiseTeilen: boolean,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt' | 'eigener' | 'schon'> {
	pruefe(k);
	const sauber = stichwortSaeubern(stichwort);
	// Leer oder ungueltig: kann kein Haushalt tragen — „unbekannt“, nicht „ungueltig“, damit die
	// Antwort nichts darueber verraet, welche Stichwoerter es gibt.
	if (sauber === null || sauber === 'ungueltig') return 'unbekannt';
	const [ziel] = await d.select({ id: households.id }).from(households).where(eq(households.stichwort, sauber));
	if (!ziel) return 'unbekannt';
	if (ziel.id === k.haushaltId) return 'eigener';
	try {
		// Savepoint: der Paar-Index weist eine zweite Anfrage (auch in Gegenrichtung) ab.
		await d.transaction(async (tx) => {
			await tx.insert(haushaltVerbindungen).values({
				vonHouseholdId: k.haushaltId,
				anHouseholdId: ziel.id,
				vonEingang: eingang,
				vonPreiseTeilen: preiseTeilen,
				angefragtVon: k.nutzerId
			});
		});
		return 'ok';
	} catch (e) {
		if (pgConstraint(e) === 'haushalt_verbindungen_paar_unique') return 'schon';
		throw e;
	}
}

/** Nur die angefragte Seite nimmt an und waehlt dabei ihre Einstellungen. */
export async function verbindungAnnehmen(
	k: Zugriffskontext,
	verbindungId: string,
	eingang: EingangsModus,
	preiseTeilen: boolean,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt'> {
	pruefe(k);
	const getroffen = await d
		.update(haushaltVerbindungen)
		.set({ status: 'verbunden', verbundenAm: new Date(), anEingang: eingang, anPreiseTeilen: preiseTeilen })
		.where(
			and(
				eq(haushaltVerbindungen.id, verbindungId),
				eq(haushaltVerbindungen.anHouseholdId, k.haushaltId),
				eq(haushaltVerbindungen.status, 'angefragt')
			)
		)
		.returning({ id: haushaltVerbindungen.id });
	return getroffen.length === 1 ? 'ok' : 'unbekannt';
}

/** Angefragte Seite lehnt ab ODER anfragende zieht zurueck — die offene Anfrage verschwindet. */
export async function verbindungAblehnen(k: Zugriffskontext, verbindungId: string, d: Verbindung = db): Promise<'ok' | 'unbekannt'> {
	pruefe(k);
	const weg = await d
		.delete(haushaltVerbindungen)
		.where(and(eq(haushaltVerbindungen.id, verbindungId), eq(haushaltVerbindungen.status, 'angefragt'), meineSeite(k.haushaltId)))
		.returning({ id: haushaltVerbindungen.id });
	return weg.length === 1 ? 'ok' : 'unbekannt';
}

/** Setzt nur die EIGENEN Spalten — je nachdem, welche Seite dieser Haushalt ist. */
export async function verbindungEinstellen(
	k: Zugriffskontext,
	verbindungId: string,
	eingang: EingangsModus,
	preiseTeilen: boolean,
	d: Verbindung = db
): Promise<'ok' | 'unbekannt'> {
	pruefe(k);
	const [v] = await d.select().from(haushaltVerbindungen).where(and(eq(haushaltVerbindungen.id, verbindungId), meineSeite(k.haushaltId)));
	if (!v) return 'unbekannt';
	const werte =
		v.vonHouseholdId === k.haushaltId
			? { vonEingang: eingang, vonPreiseTeilen: preiseTeilen }
			: { anEingang: eingang, anPreiseTeilen: preiseTeilen };
	await d.update(haushaltVerbindungen).set(werte).where(eq(haushaltVerbindungen.id, v.id));
	return 'ok';
}

/**
 * Trennen (jede Seite), in EINER Transaktion: offene Zuordnungen zwischen beiden (beide
 * Richtungen) → `zurueckgenommen` samt Ziel-Bon, Vormerkungen auf die jeweils andere Seite →
 * null, Verbindung weg. Angenommene bleiben beim Ziel — ablehnen geht dort auch danach.
 */
export async function verbindungTrennen(k: Zugriffskontext, verbindungId: string, d: Verbindung = db): Promise<'ok' | 'unbekannt'> {
	pruefe(k);
	return d.transaction(async (tx) => {
		const [v] = await tx
			.select()
			.from(haushaltVerbindungen)
			.where(and(eq(haushaltVerbindungen.id, verbindungId), meineSeite(k.haushaltId)))
			.for('update');
		if (!v) return 'unbekannt';
		const a = v.vonHouseholdId;
		const b = v.anHouseholdId;
		const zwischen = or(
			and(eq(zuordnungen.vonHouseholdId, a), eq(zuordnungen.zielHouseholdId, b)),
			and(eq(zuordnungen.vonHouseholdId, b), eq(zuordnungen.zielHouseholdId, a))
		);
		const offen = await tx
			.select({ id: zuordnungen.id })
			.from(zuordnungen)
			.where(and(zwischen, eq(zuordnungen.status, 'offen')))
			.for('update');
		for (const z of offen) {
			await zielBonEntfernen(tx, z.id);
			await tx.update(zuordnungen).set({ status: 'zurueckgenommen' }).where(eq(zuordnungen.id, z.id));
		}
		// Vormerkungen: Zeilen in Bons von A, die fuer B vorgemerkt sind, und umgekehrt.
		for (const [eigen, fremd] of [
			[a, b],
			[b, a]
		]) {
			await tx
				.update(receiptItems)
				.set({ fuerHouseholdId: null })
				.where(
					and(
						eq(receiptItems.fuerHouseholdId, fremd),
						inArray(receiptItems.receiptId, tx.select({ id: receipts.id }).from(receipts).where(eq(receipts.householdId, eigen)))
					)
				);
		}
		await tx.delete(haushaltVerbindungen).where(eq(haushaltVerbindungen.id, v.id));
		return 'ok';
	});
}

/**
 * Die verbundenen Haushalte (nicht die angefragten) — fuer die Auswahl „für …“ beim Zuordnen.
 * `eingang` ist der Modus der ANDEREN Seite: er gilt fuer das, was man dorthin schickt.
 * Ohne Faehigkeitspruefung: die Aufrufer (Zuordnen, Abschicken) pruefen selbst.
 */
export async function verbundeneHaushalte(
	householdId: string,
	d: Verbindung = db
): Promise<{ householdId: string; name: string; eingang: EingangsModus }[]> {
	const zeilen = await d
		.select({
			householdId: households.id,
			name: households.name,
			eingang: sql<EingangsModus>`case when ${haushaltVerbindungen.vonHouseholdId} = ${householdId} then ${haushaltVerbindungen.anEingang} else ${haushaltVerbindungen.vonEingang} end`
		})
		.from(haushaltVerbindungen)
		.innerJoin(
			households,
			sql`${households.id} = case when ${haushaltVerbindungen.vonHouseholdId} = ${householdId} then ${haushaltVerbindungen.anHouseholdId} else ${haushaltVerbindungen.vonHouseholdId} end`
		)
		.where(and(eq(haushaltVerbindungen.status, 'verbunden'), meineSeite(householdId)))
		.orderBy(households.name);
	return zeilen;
}

export type VerbindungsZeile = {
	id: string;
	anderer: { name: string };
	status: 'angefragt' | 'verbunden';
	richtung: 'ausgehend' | 'eingehend';
	meinEingang: EingangsModus;
	meinePreiseTeilen: boolean;
};

/** Fuer die Verbindungsseite: alle Verbindungen und Anfragen dieses Haushalts, vom anderen nur der Name. */
export async function verbindungenLaden(k: Zugriffskontext, d: Verbindung = db): Promise<VerbindungsZeile[]> {
	pruefe(k);
	const zeilen = await d
		.select({ v: haushaltVerbindungen, name: households.name })
		.from(haushaltVerbindungen)
		.innerJoin(
			households,
			sql`${households.id} = case when ${haushaltVerbindungen.vonHouseholdId} = ${k.haushaltId} then ${haushaltVerbindungen.anHouseholdId} else ${haushaltVerbindungen.vonHouseholdId} end`
		)
		.where(meineSeite(k.haushaltId))
		.orderBy(households.name);
	return zeilen.map(({ v, name }) => {
		const ausgehend = v.vonHouseholdId === k.haushaltId;
		return {
			id: v.id,
			anderer: { name },
			status: v.status,
			richtung: ausgehend ? 'ausgehend' : 'eingehend',
			meinEingang: ausgehend ? v.vonEingang : v.anEingang,
			meinePreiseTeilen: ausgehend ? v.vonPreiseTeilen : v.anPreiseTeilen
		};
	});
}

/** Fuer die Rueckfrage beim Trennen: wie viele Eingaenge zwischen beiden noch offen sind. */
export async function offeneEingaengeZwischen(k: Zugriffskontext, verbindungId: string, d: Verbindung = db): Promise<number> {
	pruefe(k);
	const [v] = await d.select().from(haushaltVerbindungen).where(and(eq(haushaltVerbindungen.id, verbindungId), meineSeite(k.haushaltId)));
	if (!v) return 0;
	const [z] = await d
		.select({ n: sql<number>`count(*)::int` })
		.from(zuordnungen)
		.where(
			and(
				eq(zuordnungen.status, 'offen'),
				or(
					and(eq(zuordnungen.vonHouseholdId, v.vonHouseholdId), eq(zuordnungen.zielHouseholdId, v.anHouseholdId)),
					and(eq(zuordnungen.vonHouseholdId, v.anHouseholdId), eq(zuordnungen.zielHouseholdId, v.vonHouseholdId))
				)
			)
		);
	return z?.n ?? 0;
}
