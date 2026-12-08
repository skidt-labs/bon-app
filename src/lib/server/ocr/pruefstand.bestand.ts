/**
 * Die bestaetigten Bons fuer den Pruefstand (pruefstand.ts): Artikel aus der Datenbank
 * (`read only`), Kaesten FRISCH aus einem OCR-Dienst mit Ecken. Nur fuer Messlaeufe — siehe
 * pruefstand.run.test.ts. Gibt Inhalte zurueck; wer aufruft, gibt nur Zaehler aus.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Kasten } from '$lib/bons/reihen';
import type { PruefBon } from './pruefstand';
import type { LineType } from '$lib/bons/zeilenarten';

type Erkennung = { text: string; box: [number, number, number, number]; ecken?: Kasten['ecken'] };

export type BestandBon = PruefBon & { id: string; positionen: { rawText: string; lineType: LineType; totalPriceCents: number }[] };

export async function frischeBons(): Promise<{ bons: BestandBon[]; ohneBild: number; ohneEcken: number }> {
	const { db } = await import('$lib/server/db');
	const { receipts, receiptItems } = await import('$lib/server/db/schema');
	const ordner = resolve(process.env.PRUEF_BILDER ?? 'data/receipts');
	const url = process.env.PADDLE_PROBE_URL ?? 'http://127.0.0.1:58800';

	const { liste, items } = await db.transaction(async (tx) => {
		await tx.execute(sql`set transaction read only`);
		const liste = await tx.select({ id: receipts.id, imagePath: receipts.imagePath }).from(receipts).where(eq(receipts.status, 'confirmed'));
		const items = liste.length
			? await tx
					.select({ receiptId: receiptItems.receiptId, rawText: receiptItems.rawText, lineType: receiptItems.lineType, totalPriceCents: receiptItems.totalPriceCents })
					.from(receiptItems)
					.where(inArray(receiptItems.receiptId, liste.map((b) => b.id)))
			: [];
		return { liste, items };
	});

	let ohneBild = 0;
	let ohneEcken = 0;
	const bons: BestandBon[] = [];
	for (const b of liste) {
		let bild: Buffer;
		if (b.imagePath === null) {
			ohneBild++; // R2a: Ziel-Bon ohne Foto
			continue;
		}
		try {
			bild = await readFile(join(ordner, b.imagePath));
		} catch {
			ohneBild++;
			continue;
		}
		const antwort = await fetch(`${url}/ocr`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bild) });
		if (!antwort.ok) throw new Error(`OCR-Dienst antwortet ${antwort.status}`);
		const { erkennungen = [] } = (await antwort.json()) as { erkennungen?: Erkennung[] };
		const kaesten = erkennungen.filter((e) => e.text.trim() !== '').map(({ text, box, ecken }) => ({ text, box, ecken }));
		if (!kaesten.some((k) => k.ecken)) ohneEcken++;
		bons.push({
			id: b.id,
			kaesten,
			artikel: items.filter((i) => i.receiptId === b.id && i.lineType === 'article'),
			positionen: items.filter((i) => i.receiptId === b.id)
		});
	}
	return { bons, ohneBild, ohneEcken };
}
