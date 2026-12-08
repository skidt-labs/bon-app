/**
 * R2a Zaehlregel (Entwurf 2026-12-07-haushalte-r2a, „Zählen“): Zeilen mit einer Zuordnung
 * `offen` oder `angenommen` zaehlen beim Absender nicht. Gegen bon_test, zurueckgerollt.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/zaehlen.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { households, receipts, receiptItems, zuordnungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { bonsImFenster, positionenZu, monatsSummenLaden } from '$lib/server/berichte/abfragen';
import { monatszahlenLaden } from '$lib/server/berichte/monatszahlen';
import { exportLaden } from '$lib/server/berichte/export';
import { listeLaden } from '$lib/server/bons/liste';
import { leererFilter } from '$lib/berichte/filter';
import { monatsgrenzen } from '$lib/server/zeit';
import { abgegebenJeZiel } from './zaehlen';

const AN = process.env.RUN_DB_TESTS === '1';
const MONAT = '2026-11';

type Aufbau = { k: Zugriffskontext; bonId: string; zuordnungIds: string[] };

/**
 * Bon 10,00 €: Z1 2,29 (an B offen), Z2 1,19 (an B angenommen), Z3 −0,20 Rabatt auf Z2
 * (wandert mit), Z4 6,72 bleibt. Abgegeben 3,28, bei uns 6,72.
 */
async function aufbau(tx: Tx): Promise<Aufbau> {
	const { haushaltId, nutzerId, k } = await testHaushalt(tx);
	const [b] = await tx
		.insert(households)
		.values({ name: 'Haushalt Beispiel', slug: `test-${randomUUID()}` })
		.returning({ id: households.id });
	const [bon] = await tx
		.insert(receipts)
		.values({
			householdId: haushaltId,
			uploadedBy: nutzerId,
			imagePath: 'test/zaehlen.webp',
			thumbPath: 'test/zaehlen.thumb.webp',
			status: 'confirmed',
			sichtbarkeit: 'geteilt',
			merchantNameRaw: 'Musterladen',
			purchasedAt: new Date('2026-11-05T10:00:00Z'),
			totalGrossCents: 1000
		})
		.returning({ id: receipts.id });
	const zuordnung = async (status: 'offen' | 'angenommen') => {
		const [z] = await tx
			.insert(zuordnungen)
			.values({ quelleReceiptId: bon.id, vonHouseholdId: haushaltId, zielHouseholdId: b.id, status, absenderUserId: nutzerId })
			.returning({ id: zuordnungen.id });
		return z.id;
	};
	const offen = await zuordnung('offen');
	const angenommen = await zuordnung('angenommen');
	await tx.insert(receiptItems).values([
		{ receiptId: bon.id, lineNo: 1, rawText: 'Milch', totalPriceCents: 229, zuordnungId: offen },
		{ receiptId: bon.id, lineNo: 2, rawText: 'Brot', totalPriceCents: 119, zuordnungId: angenommen },
		{ receiptId: bon.id, lineNo: 3, rawText: 'Rabatt', lineType: 'discount', totalPriceCents: -20, appliesToLine: 2, zuordnungId: angenommen },
		{ receiptId: bon.id, lineNo: 4, rawText: 'Kaese', totalPriceCents: 672 }
	]);
	return { k, bonId: bon.id, zuordnungIds: [offen, angenommen] };
}

async function zaehlt(tx: Tx, a: Aufbau) {
	const d = tx as never;
	const grenzen = monatsgrenzen(MONAT)!;
	const [bon] = await bonsImFenster(d, a.k, { umfang: 'haushalt' }, grenzen);
	const positionen = await positionenZu(d, [a.bonId]);
	const monate = await monatsSummenLaden(d, a.k, { umfang: 'haushalt' });
	const kachel = await monatszahlenLaden(d, a.k, MONAT);
	return { cents: bon.cents, zeilen: positionen.map((p) => p.lineNo), monat: monate[MONAT], kachel: kachel.bestaetigt.cent };
}

describe.skipIf(!AN)('Zaehlregel: abgegebene Positionen zaehlen beim Absender nicht', () => {
	it('offen + angenommen samt mitgewandertem Rabatt fallen heraus (10,00 − 3,28 = 6,72)', () =>
		zurueckgerollt(async (tx) => {
			const a = await aufbau(tx);
			expect(await zaehlt(tx, a)).toEqual({ cents: 672, zeilen: [4], monat: 672, kachel: 672 });
		}));

	it('nach Ablehnen (bzw. Zuruecknehmen) zaehlt wieder alles beim Absender', () =>
		zurueckgerollt(async (tx) => {
			const a = await aufbau(tx);
			await tx.update(zuordnungen).set({ status: 'abgelehnt' }).where(eq(zuordnungen.id, a.zuordnungIds[0]));
			await tx.update(zuordnungen).set({ status: 'zurueckgenommen' }).where(eq(zuordnungen.id, a.zuordnungIds[1]));
			expect(await zaehlt(tx, a)).toEqual({ cents: 1000, zeilen: [1, 2, 3, 4], monat: 1000, kachel: 1000 });
		}));

	it('abgegebenJeZiel und Bonliste: gedruckte Summe bleibt, Zusatz nennt Ziel und Betrag', () =>
		zurueckgerollt(async (tx) => {
			const a = await aufbau(tx);
			const je = await abgegebenJeZiel(tx as never, [a.bonId]);
			expect(je.get(a.bonId)).toEqual([{ haushalt: 'Haushalt Beispiel', cents: 328 }]);
			const { bons } = await listeLaden(tx as never, a.k, { status: 'alle', monat: null, haendler: null, suche: null });
			const zeile = bons.find((b) => b.id === a.bonId)!;
			expect(zeile.totalGrossCents).toBe(1000);
			expect(zeile.abgegeben).toEqual([{ haushalt: 'Haushalt Beispiel', cents: 328 }]);
			expect((await abgegebenJeZiel(tx as never, [])).size).toBe(0);
		}));

	it('Export: alle Zeilen bleiben (Papier), abgegeben_an nennt den Haushalt', () =>
		zurueckgerollt(async (tx) => {
			const a = await aufbau(tx);
			const { zeilen } = await exportLaden(tx as never, a.k, leererFilter({ art: 'monat', monat: MONAT }));
			const eigene = zeilen.filter((z) => z.bonId === a.bonId);
			expect(eigene.map((z) => [z.lineNo, z.abgegebenAn])).toEqual([
				[1, 'Haushalt Beispiel'],
				[2, 'Haushalt Beispiel'],
				[3, 'Haushalt Beispiel'],
				[4, null]
			]);
		}));
});
