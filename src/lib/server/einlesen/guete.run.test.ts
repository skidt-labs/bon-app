import { describe, it } from 'vitest';
import { sql } from 'drizzle-orm';
import sharp, { type Sharp } from 'sharp';
import { join, resolve } from 'node:path';
import { helligkeit, schaerfe, MESS_KANTE } from '$lib/client/bild/guete';

/**
 * Wo liegen die Schwellen „dunkel“ und „unscharf“? (Entwurf 2026-10-30-warnung-pdf, „Browser“)
 * Hinter RUN_GUETEPROBE=1. LIEST NUR (Datenbank `read only`, Bilddateien lesend) und gibt NUR
 * Zahlen aus — keine Bilder, keine Inhalte:
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon" RUN_GUETEPROBE=1 GUETE_BILDER=data/receipts \
 *     npx vitest run src/lib/server/einlesen/guete.run.test.ts --reporter=verbose
 *
 * Je Bon das gespeicherte Bild, auf MESS_KANTE verkleinert und grau — wie im Browser.
 * Gruppen: bestaetigt (gut gelesen) und fehlgeschlagen (schlecht oder kein Bon), dazu
 * abgewandelte Fassungen der bestaetigten (weichgezeichnet, abgedunkelt).
 *
 * Messung 06.11.2026: bestaetigt Helligkeit min 128, Schaerfe min 1061; abgedunkelt (40 %)
 * Helligkeit max 97; weichgezeichnet (Sigma 2) Schaerfe max 36 → Schwellen 110 / 300.
 */
const AUS = process.env.RUN_GUETEPROBE !== '1';

const q = (werte: number[], p: number) => {
	const s = [...werte].sort((a, b) => a - b);
	return Math.round(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] ?? NaN);
};

describe.skipIf(AUS)('Guete der gespeicherten Bilder', () => {
	it('zaehlt Helligkeit und Schaerfe je Gruppe', async () => {
		const { db } = await import('$lib/server/db');
		const { receipts } = await import('$lib/server/db/schema');
		// Die Testumgebung lenkt RECEIPT_DIR auf einen Wegwerf-Ordner um — der Messlauf nennt
		// seinen Bildordner deshalb selbst (Vorgabe: die Ablage im Arbeitsverzeichnis).
		const ordner = resolve(process.env.GUETE_BILDER ?? 'data/receipts');
		const receiptPathFor = (p: string) => join(ordner, p);
		const bons = await db.transaction(async (tx) => {
			await tx.execute(sql`set transaction read only`);
			return tx.select({ status: receipts.status, imagePath: receipts.imagePath }).from(receipts).where(sql`${receipts.status} in ('confirmed','failed')`);
		});
		const gruppen: Record<string, { h: number[]; s: number[]; fehlt: number }> = {};
		for (const b of bons) {
			const g = (gruppen[b.status] ??= { h: [], s: [], fehlt: 0 });
			if (b.imagePath === null) continue; // R2a: Ziel-Bon ohne Foto
			try {
				const { data, info } = await sharp(receiptPathFor(b.imagePath))
					.resize({ width: MESS_KANTE, height: MESS_KANTE, fit: 'inside' })
					.grayscale()
					.raw()
					.toBuffer({ resolveWithObject: true });
				const grau = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
				g.h.push(helligkeit(grau));
				g.s.push(schaerfe(grau, info.width, info.height));
			} catch {
				g.fehlt++;
			}
		}
		const zahlen: Record<string, unknown> = Object.fromEntries(
			Object.entries(gruppen).map(([k, g]) => [
				k,
				{
					n: g.h.length,
					fehlt: g.fehlt,
					helligkeit: { min: q(g.h, 0), p05: q(g.h, 0.05), p50: q(g.h, 0.5) },
					schaerfe: { min: q(g.s, 0), p05: q(g.s, 0.05), p10: q(g.s, 0.1), p50: q(g.s, 0.5) }
				}
			])
		);
		// Abwandlungen der bestaetigten Bilder: weichgezeichnet (wie verwackelt/unscharf) und
		// abgedunkelt — so muessen schlechte Fotos aussehen, damit die Schwellen sie fangen.
		const abw: Record<string, { h: number[]; s: number[] }> = { weich2: { h: [], s: [] }, weich4: { h: [], s: [] }, dunkel40: { h: [], s: [] } };
		for (const b of bons.filter((x): x is typeof x & { imagePath: string } => x.status === 'confirmed' && x.imagePath !== null)) {
			for (const [name, f] of [
				['weich2', (x: Sharp) => x.blur(2)],
				['weich4', (x: Sharp) => x.blur(4)],
				['dunkel40', (x: Sharp) => x.linear(0.4, 0)]
			] as const) {
				const bild = await sharp(receiptPathFor(b.imagePath)).resize({ width: 1600, height: 1600, fit: 'inside' }).toBuffer();
				const { data, info } = await f(sharp(bild))
					.resize({ width: MESS_KANTE, height: MESS_KANTE, fit: 'inside' })
					.grayscale()
					.raw()
					.toBuffer({ resolveWithObject: true });
				const grau = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
				abw[name].h.push(helligkeit(grau));
				abw[name].s.push(schaerfe(grau, info.width, info.height));
			}
		}
		for (const [k, g] of Object.entries(abw)) {
			zahlen[k] = { helligkeit: { p50: q(g.h, 0.5), p95: q(g.h, 0.95), max: q(g.h, 1) }, schaerfe: { p50: q(g.s, 0.5), p95: q(g.s, 0.95), max: q(g.s, 1) } };
		}
		console.log(JSON.stringify(zahlen));
	}, 300_000);
});
