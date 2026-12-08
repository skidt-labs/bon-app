import { inArray, sql, type SQL } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { households, receiptItems, zuordnungen } from '$lib/server/db/schema';

/**
 * R2a Zaehlregel (Entwurf 2026-12-07-haushalte-r2a, „Zählen“): eine Zeile zaehlt beim Absender
 * NICHT, wenn ihre `zuordnung_id` auf eine Zuordnung `offen` oder `angenommen` zeigt — offen
 * zaehlt sie nirgends (gewollt), angenommen beim Ziel. `abgelehnt`/`zurueckgenommen` geben sie
 * zurueck.
 *
 * Nur hier steht die Regel; Berichte, Monatskacheln, Liste und Budgets nehmen die Ausdruecke.
 * Die Differenz-Pruefung (Positionen gegen gedruckte Summe) rechnet weiter mit ALLEN Zeilen —
 * sie prueft das Papier.
 *
 * `"receipts"."id"` ausgeschrieben: in einer Abfrage ueber EINE Tabelle laesst drizzle den
 * Tabellennamen weg, und ein nacktes "id" meinte in der Unterabfrage die innere Tabelle
 * (Befund 07.10.2026, liste.ts).
 */
const ZAEHLT_WOANDERS = sql.raw(`('offen', 'angenommen')`);

/** Summe der abgegebenen Zeilen des aktuellen `receipts`-Datensatzes (0, wenn keine). */
export const abgegebenCents: SQL<number> = sql<number>`(select coalesce(sum(ri.total_price_cents), 0)::int from receipt_items ri join zuordnungen z on z.id = ri.zuordnung_id where ri.receipt_id = "receipts"."id" and z.status in ${ZAEHLT_WOANDERS})`;

/** „Bei uns zählt“: gedruckte Summe minus abgegebene Zeilen; ohne Summe bleibt es null. */
export const beiUnsCents: SQL<number | null> = sql<number | null>`("receipts"."total_gross_cents" - ${abgegebenCents})`;

/** Fuer Abfragen auf `receipt_items`: zaehlt diese Zeile bei ihrem eigenen Bon? */
export const zeileZaehltBeiUns: SQL<boolean> = sql<boolean>`("receipt_items"."zuordnung_id" is null or not exists (select 1 from zuordnungen z where z.id = "receipt_items"."zuordnung_id" and z.status in ${ZAEHLT_WOANDERS}))`;

/**
 * Fuer den Listen-Zusatz „davon 0,99 € an Zentrale“: je Bon die abgegebenen Betraege nach
 * Ziel-Haushalt, nach Name sortiert. Bons ohne Abgegebenes fehlen in der Karte.
 */
export async function abgegebenJeZiel(
	d: typeof Db,
	receiptIds: string[]
): Promise<Map<string, { haushalt: string; cents: number }[]>> {
	const ergebnis = new Map<string, { haushalt: string; cents: number }[]>();
	if (receiptIds.length === 0) return ergebnis;
	const zeilen = await d
		.select({
			receiptId: receiptItems.receiptId,
			haushalt: households.name,
			cents: sql<number>`sum(${receiptItems.totalPriceCents})::int`
		})
		.from(receiptItems)
		.innerJoin(zuordnungen, sql`${zuordnungen.id} = ${receiptItems.zuordnungId}`)
		.innerJoin(households, sql`${households.id} = ${zuordnungen.zielHouseholdId}`)
		.where(sql`${inArray(receiptItems.receiptId, receiptIds)} and ${zuordnungen.status} in ${ZAEHLT_WOANDERS}`)
		.groupBy(receiptItems.receiptId, households.name)
		.orderBy(households.name);
	for (const z of zeilen) ergebnis.set(z.receiptId, [...(ergebnis.get(z.receiptId) ?? []), { haushalt: z.haushalt, cents: z.cents }]);
	return ergebnis;
}
