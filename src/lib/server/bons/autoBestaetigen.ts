import { and, count, eq, isNotNull, ne, or, sql } from 'drizzle-orm';
import type { LineType } from '$lib/bons/zeilenarten';
import type { db as Db } from '$lib/server/db';
import { households, receiptItems, receipts } from '$lib/server/db/schema';
import { haendlerBekannt } from '$lib/server/extraction/haendler-angleichen';

/**
 * Regel B (Entwurf 2026-12-07-erkennung-optimieren, §4): wann ein frisch gelesener Bon ohne
 * Menschen bestätigt werden darf. Rein — Worker (Task 6) und Messlauf fragen dieselbe Funktion.
 */
export type AutoBon = {
	reasons: unknown[] | null;
	vermutetesOriginalId: string | null;
	totalGrossCents: number | null;
	purchasedAt: Date | null;
	merchantNameRaw: string | null;
	privatGewuenscht: boolean | null;
	/** Der (angeglichene) Händlername steht schon auf einem bestätigten Bon des Haushalts. */
	haendlerBekannt: boolean;
	haushaltAn: boolean;
};
export type AutoZeile = {
	lineType: LineType;
	categorySource: 'rule' | 'llm' | 'manual' | 'none' | null;
	categoryId: string | null;
	/** 100 = Regel vom selben Händler (oder feste Regel), 60 = gelernt bei einem anderen Händler. */
	confidence: number | null;
};
export type AutoGrund = 'aus' | 'gruende' | 'doppel' | 'kopf' | 'haendler' | 'privat' | 'keine_artikel' | 'kategorie';
export const AUTO_GRUENDE: readonly AutoGrund[] = ['aus', 'gruende', 'doppel', 'kopf', 'haendler', 'privat', 'keine_artikel', 'kategorie'];

export function autoBestaetigbar(bon: AutoBon, zeilen: AutoZeile[]): { ok: true } | { ok: false; grund: AutoGrund } {
	if (!bon.haushaltAn) return { ok: false, grund: 'aus' };
	if (bon.reasons && bon.reasons.length > 0) return { ok: false, grund: 'gruende' };
	if (bon.vermutetesOriginalId) return { ok: false, grund: 'doppel' };
	if (bon.totalGrossCents === null || bon.purchasedAt === null || !bon.merchantNameRaw?.trim()) {
		return { ok: false, grund: 'kopf' };
	}
	// Erkennung optimieren (08.12.2026): ein verlesener Name („MusterladenNrd“, „DI“) wäre ein neuer
	// Händler — Geld richtig, Auswertung falsch. Unbekannte Händler sortiert ein Mensch.
	if (!bon.haendlerBekannt) return { ok: false, grund: 'haendler' };
	if (bon.privatGewuenscht === true) return { ok: false, grund: 'privat' };
	const artikel = zeilen.filter((z) => z.lineType === 'article');
	// Ohne Artikelzeile wäre „jede Artikelzeile sicher“ leer-wahr — ein Bon aus nur Pfand
	// oder Info bleibt beim Menschen (Review Focus 2).
	if (artikel.length === 0) return { ok: false, grund: 'keine_artikel' };
	// Nur Konfidenz 100: die 60er-Stufe (Regel von einem anderen Händler) ist am Prüfsatz nicht
	// gemessen — bis dahin entscheidet bei ihr ein Mensch (Review 08.12.2026).
	if (!artikel.every((z) => z.categorySource === 'rule' && z.categoryId !== null && z.confidence === 100)) {
		return { ok: false, grund: 'kategorie' };
	}
	return { ok: true };
}

/**
 * Die Händlernamen, die im Haushalt schon ein MENSCH bestätigt hat — für das Angleichen in der
 * Nachbearbeitung und für „Händler bekannt“ in Regel B. Automatisch bestätigte Bons zählen nicht
 * (sonst bestätigte sich ein verlesener Name selbst). Private Bons nur die des eigenen Hochladers:
 * ein Händlername aus einem privaten Bon eines anderen Mitglieds soll nichts beeinflussen.
 */
export async function bekannteHaendlerNamen(
	householdId: string,
	uploadedBy: string,
	d: typeof Db,
	ohne: string | null = null
): Promise<string[]> {
	const zeilen = await d
		.selectDistinct({ name: receipts.merchantNameRaw })
		.from(receipts)
		.where(
			and(
				eq(receipts.householdId, householdId),
				eq(receipts.status, 'confirmed'),
				eq(receipts.autoBestaetigt, false),
				isNotNull(receipts.merchantNameRaw),
				or(eq(receipts.sichtbarkeit, 'geteilt'), eq(receipts.uploadedBy, uploadedBy)),
				...(ohne ? [ne(receipts.id, ohne)] : [])
			)
		);
	return zeilen.map((z) => z.name!).filter((n) => n.trim() !== '');
}

export type AutoErgebnis = { bestaetigt: boolean; grund: AutoGrund | 'status' | null };

/**
 * Was der Worker gespeichert hat, bevor die Kategorien kommen (Review 08.12.2026): das Einsortieren
 * dauert Sekunden bis Minuten, und in der Zeit steht der Bon schon in der Prüfung. Hat ein Mensch
 * dort etwas geändert, gilt sein Stand — automatisch bestätigt wird nur der unveränderte.
 */
export type AutoStand = { totalGrossCents: number | null; purchasedAt: Date | null; merchantNameRaw: string | null; zeilen: number };

export async function autoStandLesen(receiptId: string, d: typeof Db): Promise<AutoStand | null> {
	const [k] = await d
		.select({ totalGrossCents: receipts.totalGrossCents, purchasedAt: receipts.purchasedAt, merchantNameRaw: receipts.merchantNameRaw })
		.from(receipts)
		.where(eq(receipts.id, receiptId));
	if (!k) return null;
	const [{ n }] = await d.select({ n: count() }).from(receiptItems).where(eq(receiptItems.receiptId, receiptId));
	return { ...k, zeilen: Number(n) };
}

/**
 * Regel B im Worker, nach dem Einsortieren. Bestätigt nur aus `review` heraus (bewachtes
 * UPDATE): hat ein Mensch inzwischen bestätigt, verworfen oder bearbeitet, bleibt alles, wie
 * es ist. Wirft nie — ein Bon, der nicht automatisch bestätigt wird, wartet einfach auf einen
 * Menschen.
 */
export async function autoBestaetigen(receiptId: string, d: typeof Db, stand?: AutoStand | null): Promise<AutoErgebnis> {
	try {
		const [bon] = await d
			.select({
				status: receipts.status,
				householdId: receipts.householdId,
				uploadedBy: receipts.uploadedBy,
				reasons: receipts.needsReviewReason,
				vermutetesOriginalId: receipts.vermutetesOriginalId,
				totalGrossCents: receipts.totalGrossCents,
				purchasedAt: receipts.purchasedAt,
				merchantNameRaw: receipts.merchantNameRaw,
				privatGewuenscht: receipts.privatGewuenscht,
				zuordnungId: receipts.zuordnungId,
				haushaltAn: households.autoBestaetigen
			})
			.from(receipts)
			.innerJoin(households, eq(households.id, receipts.householdId))
			.where(eq(receipts.id, receiptId));
		// Ziel-Bons (R2a) entstehen nicht aus einem Foto — sie gehen nie diesen Weg.
		if (!bon || bon.status !== 'review' || bon.zuordnungId !== null) return { bestaetigt: false, grund: 'status' };
		const zeilen = await d
			.select({
				lineType: receiptItems.lineType,
				categorySource: receiptItems.categorySource,
				categoryId: receiptItems.categoryId,
				confidence: receiptItems.confidence
			})
			.from(receiptItems)
			.where(eq(receiptItems.receiptId, receiptId));
		const bekannte = bon.haushaltAn ? await bekannteHaendlerNamen(bon.householdId, bon.uploadedBy, d, receiptId) : [];
		const urteil = autoBestaetigbar(
			{
				reasons: bon.reasons,
				vermutetesOriginalId: bon.vermutetesOriginalId,
				totalGrossCents: bon.totalGrossCents,
				purchasedAt: bon.purchasedAt,
				merchantNameRaw: bon.merchantNameRaw,
				privatGewuenscht: bon.privatGewuenscht,
				haendlerBekannt: haendlerBekannt(bon.merchantNameRaw, bekannte),
				haushaltAn: bon.haushaltAn
			},
			zeilen as AutoZeile[]
		);
		if (!urteil.ok) return { bestaetigt: false, grund: urteil.grund };
		// Ohne Stand des Workers gilt der eben gelesene (schützt wenigstens das Fenster bis zum UPDATE).
		const soll = stand ?? { totalGrossCents: bon.totalGrossCents, purchasedAt: bon.purchasedAt, merchantNameRaw: bon.merchantNameRaw, zeilen: zeilen.length };
		// Alles in EINEM bewachten UPDATE: Status, Kopf wie gespeichert, nicht privat gewünscht, gleich
		// viele Zeilen, keine von Hand korrigiert, einsortiert oder für einen anderen Haushalt vorgemerkt.
		const getroffen = await d
			.update(receipts)
			.set({ status: 'confirmed', confirmedAt: new Date(), confirmedBy: null, autoBestaetigt: true, sichtbarkeit: 'geteilt' })
			.where(
				and(
					eq(receipts.id, receiptId),
					eq(receipts.status, 'review'),
					sql`${receipts.totalGrossCents} is not distinct from ${soll.totalGrossCents}`,
					sql`${receipts.purchasedAt} is not distinct from ${soll.purchasedAt?.toISOString() ?? null}::timestamptz`,
					sql`${receipts.merchantNameRaw} is not distinct from ${soll.merchantNameRaw}`,
					sql`${receipts.privatGewuenscht} is not true`,
					sql`(select count(*) from ${receiptItems} where ${receiptItems.receiptId} = ${receipts.id}) = ${soll.zeilen}`,
					sql`not exists (select 1 from ${receiptItems} where ${receiptItems.receiptId} = ${receipts.id} and (${receiptItems.corrected} or ${receiptItems.categorySource} = 'manual' or ${receiptItems.fuerHouseholdId} is not null))`
				)
			)
			.returning({ id: receipts.id });
		return getroffen.length === 0 ? { bestaetigt: false, grund: 'status' } : { bestaetigt: true, grund: null };
	} catch (fehler) {
		console.error(`[auto-bestaetigen] Bon ${receiptId}: ${fehler instanceof Error ? fehler.message : 'unbekannter Fehler'}`);
		return { bestaetigt: false, grund: 'status' };
	}
}
