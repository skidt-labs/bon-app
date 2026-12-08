import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { receiptItems, receipts } from '$lib/server/db/schema';
import { lerneAusKorrektur } from './lernen';

/**
 * Einmal nachlernen (Erkennung optimieren, 0.18.0): bis 0.17.0 lernte nur eine Hand-Aenderung,
 * ein unveraendert bestaetigter Bon lehrte nichts. Hier holt jede Artikelzeile mit Kategorie
 * aus den von MENSCHEN bestaetigten, geteilten Bons des Haushalts das nach — ergaenzend, ohne
 * vorhandene Regeln zu ueberschreiben. Automatisch bestaetigte Bons lehren nichts (sonst lernte
 * die App aus sich selbst), private auch nicht (Produktnamen sind im Haushalt sichtbar).
 *
 * Gibt nur Zahlen zurueck — nichts vom Bon-Inhalt.
 */
export async function ausBestaetigtenLernen(householdId: string, d: typeof db = db): Promise<{ bons: number; zeilen: number }> {
	const zeilen = await d
		.select({
			receiptId: receipts.id,
			merchantId: receipts.merchantId,
			rawText: receiptItems.rawText,
			categoryId: receiptItems.categoryId
		})
		.from(receiptItems)
		.innerJoin(receipts, eq(receipts.id, receiptItems.receiptId))
		.where(
			and(
				eq(receipts.householdId, householdId),
				eq(receipts.status, 'confirmed'),
				eq(receipts.sichtbarkeit, 'geteilt'),
				eq(receipts.autoBestaetigt, false),
				inArray(receiptItems.lineType, ['article']),
				isNotNull(receiptItems.categoryId)
			)
		)
		.orderBy(receipts.confirmedAt, receiptItems.lineNo);
	for (const z of zeilen) {
		await lerneAusKorrektur({ householdId, merchantId: z.merchantId, rawText: z.rawText, categoryId: z.categoryId!, ueberschreiben: false });
	}
	return { bons: new Set(zeilen.map((z) => z.receiptId)).size, zeilen: zeilen.length };
}
