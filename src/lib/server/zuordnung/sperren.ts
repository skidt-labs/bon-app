import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { receiptItems, zuordnungen } from '$lib/server/db/schema';
import { zielBonEntfernen } from './zielbon';

/**
 * R2a: abgeschickte Positionen gegen Neuschreiben und Loeschen (Entwurf 2026-12-07-haushalte-r2a,
 * „Alle Wege, die Positionen neu schreiben“, „Löschen des Absender-Bons“). Eine Zuordnung darf
 * sich nie still von ihrer Position loesen: Wege, die Positionen neu schreiben, weisen bei
 * abgeschickten ab; nur vorgemerkte fallen weg, und der Weg sagt, wie viele.
 */
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0];

export const ABGESCHICKT = 'Dieser Bon hat Positionen an einen anderen Haushalt abgeschickt — erst zurücknehmen.';

/**
 * Hat der Bon Zeilen an einer laufenden Zuordnung (offen oder angenommen, auch eigenstaendig)?
 * Auch eine eigenstaendige zaehlt: ihre Zeilen zaehlen beim Absender nicht, und neu geschrieben
 * zaehlten sie wieder — doppelt mit dem Ziel-Bon.
 */
export async function hatAbgeschickte(d: Pick<typeof Db, 'select'>, receiptId: string): Promise<boolean> {
	const [z] = await d
		.select({ id: receiptItems.id })
		.from(receiptItems)
		.innerJoin(zuordnungen, eq(zuordnungen.id, receiptItems.zuordnungId))
		.where(and(eq(receiptItems.receiptId, receiptId), inArray(zuordnungen.status, ['offen', 'angenommen'])))
		.limit(1);
	return z !== undefined;
}

/*
 * Die beiden SQL-Teile fuer UPDATEs auf `receipts` schreiben die Spalte voll aus: drizzle laesst
 * in Abfragen auf eine Tabelle den Tabellennamen weg, und ein nacktes "id" bezoege sich in der
 * Unterabfrage auf receipt_items.id (zaehlen.ts, gleiche Falle).
 */

/** SQL-Bedingung „dieser Bon hat keine abgeschickten Zeilen“ — fuer atomare UPDATEs auf receipts. */
export const ohneAbgeschickte = () =>
	sql`not exists (select 1 from receipt_items ri join zuordnungen z on z.id = ri.zuordnung_id where ri.receipt_id = "receipts"."id" and z.status in ('offen', 'angenommen'))`;

/** Fuer RETURNING eines UPDATEs auf receipts: wie viele Zeilen des Bons vorgemerkt sind (Stand davor). */
export const vormerkungenAnzahl = () =>
	sql<number>`(select count(*)::int from receipt_items ri where ri.receipt_id = "receipts"."id" and ri.fuer_household_id is not null)`;

/**
 * Der Absender-Bon geht in den Papierkorb oder ganz weg: offene Eingaenge beim Ziel werden
 * zurueckgezogen (Ziel-Bon weg, `zurueckgenommen`), angenommene bleiben und werden
 * eigenstaendig. FOR UPDATE wie annehmen/ablehnen (eingang.ts): wer zuerst kommt, gewinnt —
 * ein eben angenommener Eingang ist hier schon `angenommen` und bleibt.
 */
export async function offeneZurueckziehen(tx: Tx, receiptId: string): Promise<void> {
	const offen = await tx
		.select({ id: zuordnungen.id })
		.from(zuordnungen)
		.where(and(eq(zuordnungen.quelleReceiptId, receiptId), eq(zuordnungen.status, 'offen')))
		.for('update');
	for (const z of offen) {
		await zielBonEntfernen(tx, z.id);
		await tx.update(zuordnungen).set({ status: 'zurueckgenommen' }).where(eq(zuordnungen.id, z.id));
	}
	await tx
		.update(zuordnungen)
		.set({ eigenstaendigAm: sql`now()` })
		.where(and(eq(zuordnungen.quelleReceiptId, receiptId), eq(zuordnungen.status, 'angenommen'), isNull(zuordnungen.eigenstaendigAm)));
}
