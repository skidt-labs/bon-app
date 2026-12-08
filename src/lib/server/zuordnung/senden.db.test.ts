/**
 * R2a Vormerken und Abschicken (Entwurf 2026-12-07-haushalte-r2a, „Zuordnen“) gegen bon_test,
 * zurueckgerollt.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/senden.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { households, receipts, receiptItems, zuordnungen, haushaltVerbindungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { korrekturenSchema, korrekturenAnwenden } from '$lib/server/receipts/korrekturen';
import { beiUnsCents } from './zaehlen';
import { ZuordnungAbgewiesen, type AbschickErgebnis } from './senden';

const AN = process.env.RUN_DB_TESTS === '1';
const ZIEL_NAME = 'Haushalt Beispiel';

type Modus = 'direkt' | 'fragen';

async function aufbau(tx: Tx, opts: { modus?: Modus; status?: 'review' | 'confirmed'; privat?: boolean } = {}) {
	const a = await testHaushalt(tx);
	const [b] = await tx.insert(households).values({ name: ZIEL_NAME, slug: `test-${randomUUID()}` }).returning({ id: households.id });
	await tx
		.insert(haushaltVerbindungen)
		.values({ vonHouseholdId: a.haushaltId, anHouseholdId: b.id, status: 'verbunden', anEingang: opts.modus ?? 'direkt', verbundenAm: new Date() });
	const [bon] = await tx
		.insert(receipts)
		.values({
			householdId: a.haushaltId,
			uploadedBy: a.nutzerId,
			imagePath: 'test/senden.webp',
			thumbPath: 'test/senden.thumb.webp',
			status: opts.status ?? 'review',
			sichtbarkeit: opts.privat ? 'privat' : 'geteilt',
			merchantNameRaw: 'Musterladen',
			purchasedAt: new Date('2026-12-05T10:00:00Z'),
			totalGrossCents: 1000
		})
		.returning({ id: receipts.id });
	await tx.insert(receiptItems).values([
		{ receiptId: bon.id, lineNo: 1, rawText: 'Milch', totalPriceCents: 229 },
		{ receiptId: bon.id, lineNo: 2, rawText: 'Brot', totalPriceCents: 119 },
		{ receiptId: bon.id, lineNo: 3, rawText: 'Rabatt', lineType: 'discount', totalPriceCents: -20, appliesToLine: 2 },
		{ receiptId: bon.id, lineNo: 4, rawText: 'Kaese', totalPriceCents: 672 },
		{ receiptId: bon.id, lineNo: 5, rawText: 'Summe', lineType: 'info', totalPriceCents: 0 }
	]);
	return { a, zielId: b.id, bonId: bon.id };
}

/** Den Korrektur-Rumpf aus dem Bestand bauen; `fuer` je Zeilennummer. */
async function rumpf(tx: Tx, bonId: string, fuer: Record<number, string | null> = {}, privat = false) {
	const zeilen = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
	return korrekturenSchema.parse({
		receipt: { merchantNameRaw: 'Musterladen', purchasedAt: '2026-12-05T11:00:00+01:00', totalGrossCents: 1000, paymentMethod: null, privatBehalten: privat },
		items: zeilen.map((z) => ({
			id: z.id,
			lineNo: z.lineNo,
			rawText: z.rawText,
			lineType: z.lineType,
			quantity: z.quantity,
			unit: z.unit,
			unitPriceCents: z.unitPriceCents,
			totalPriceCents: z.totalPriceCents,
			vatClass: z.vatClass,
			appliesToLine: z.appliesToLine,
			categoryId: z.categoryId,
			fuer: z.lineNo in fuer ? fuer[z.lineNo] : z.fuerHouseholdId
		})),
		geloescht: []
	});
}

async function anwenden(tx: Tx, k: Zugriffskontext, bonId: string, fuer: Record<number, string | null>, bestaetigen: boolean, privat = false) {
	const [kopf] = await tx.select({ status: receipts.status }).from(receipts).where(eq(receipts.id, bonId));
	let ergebnis: AbschickErgebnis | null = null;
	await korrekturenAnwenden(tx, bonId, await rumpf(tx, bonId, fuer, privat), {
		bestaetigen,
		userId: k.nutzerId,
		ausStatus: kopf.status,
		k,
		beimAbschicken: (e) => (ergebnis = e)
	});
	return ergebnis as AbschickErgebnis | null;
}

const zielBons = (tx: Tx, zielId: string) =>
	tx.select().from(receipts).where(eq(receipts.householdId, zielId)).orderBy(asc(receipts.createdAt), asc(receipts.id));

/**
 * Die Pruefregel des Entwurfs: solange der Absender-Bon besteht, gilt beiUns(Absender) +
 * beiUns(bestaetigte Ziel-Bons) + Summe(Ziel-Bons im Eingang) = gedruckte Summe.
 */
async function pruefregel(tx: Tx, bonId: string): Promise<number> {
	const [quelle] = await tx.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, bonId));
	const ziele = await tx
		.select({ status: receipts.status, beiUns: beiUnsCents, summe: receipts.totalGrossCents })
		.from(receipts)
		.where(inArray(receipts.zuordnungId, tx.select({ id: zuordnungen.id }).from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, bonId))));
	return (quelle.c ?? 0) + ziele.reduce((s, z) => s + (z.status === 'confirmed' ? (z.beiUns ?? 0) : z.status === 'eingang' ? (z.summe ?? 0) : 0), 0);
}

describe.skipIf(!AN)('Vormerken und Abschicken', () => {
	it('Vormerkung an einem Bon in Prüfung schickt nichts', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx);
			const e = await anwenden(tx, a.k, bonId, { 1: zielId, 2: zielId }, false);
			expect(e).toBeNull();
			expect(await tx.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, bonId))).toHaveLength(0);
			const fuer = await tx.select({ n: receiptItems.lineNo, f: receiptItems.fuerHouseholdId }).from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
			expect(fuer.map((z) => z.f)).toEqual([zielId, zielId, null, null, null]);
		}));

	it('Bestätigen schickt ab: Ziel-Bon mit 2 Artikeln + mitgewandertem Rabatt, Summe stimmt, kein Bild, product_id null', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx);
			await anwenden(tx, a.k, bonId, { 1: zielId, 2: zielId }, false);
			const e = await anwenden(tx, a.k, bonId, {}, true);
			expect(e).toEqual({ abgeschickt: [{ haushalt: ZIEL_NAME, positionen: 2 }], weggefallen: [] });
			const [ziel] = await zielBons(tx, zielId);
			expect(ziel).toMatchObject({
				status: 'confirmed',
				imagePath: null,
				thumbPath: null,
				totalGrossCents: 328,
				sichtbarkeit: 'geteilt',
				uploadedBy: a.nutzerId,
				merchantNameRaw: 'Musterladen'
			});
			expect(ziel.purchasedAt?.toISOString()).toBe('2026-12-05T10:00:00.000Z');
			const zz = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, ziel.id)).orderBy(asc(receiptItems.lineNo));
			expect(zz.map((z) => [z.lineNo, z.rawText, z.totalPriceCents, z.appliesToLine, z.productId])).toEqual([
				[1, 'Milch', 229, null, null],
				[2, 'Brot', 119, null, null],
				[3, 'Rabatt', -20, 2, null]
			]);
			const [z] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, ziel.zuordnungId!));
			expect(z).toMatchObject({ status: 'angenommen', quelleReceiptId: bonId, vonHouseholdId: a.haushaltId, zielHouseholdId: zielId, zielReceiptId: ziel.id });
			const quelle = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
			expect(quelle.map((q) => [q.zuordnungId, q.fuerHouseholdId])).toEqual([
				[z.id, null],
				[z.id, null],
				[z.id, null],
				[null, null],
				[null, null]
			]);
			expect(await pruefregel(tx, bonId)).toBe(1000);
		}));

	it('Modus fragen → Ziel-Bon status eingang, Zuordnung offen', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx, { modus: 'fragen' });
			await anwenden(tx, a.k, bonId, { 4: zielId }, true);
			const [ziel] = await zielBons(tx, zielId);
			expect(ziel.status).toBe('eingang');
			const [z] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, ziel.zuordnungId!));
			expect(z.status).toBe('offen');
			expect(await pruefregel(tx, bonId)).toBe(1000);
		}));

	it('Speichern eines bestätigten Bons mit neuer Vormerkung schickt sofort', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx, { status: 'confirmed' });
			const e = await anwenden(tx, a.k, bonId, { 4: zielId }, false);
			expect(e?.abgeschickt).toEqual([{ haushalt: ZIEL_NAME, positionen: 1 }]);
			expect(await zielBons(tx, zielId)).toHaveLength(1);
			expect(await pruefregel(tx, bonId)).toBe(1000);
		}));

	it('Zeilen eines privaten Bons → Ziel-Bon geteilt, Quell-Bon bleibt privat', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx, { privat: true });
			await anwenden(tx, a.k, bonId, { 1: zielId }, true, true);
			const [quelle] = await tx.select({ s: receipts.sichtbarkeit }).from(receipts).where(eq(receipts.id, bonId));
			expect(quelle.s).toBe('privat');
			const [ziel] = await zielBons(tx, zielId);
			expect(ziel.sichtbarkeit).toBe('geteilt');
		}));

	it('weitere Zeile an offenen Ziel-Bon wird angehängt, an angenommenen → zweiter Ziel-Bon', () =>
		zurueckgerollt(async (tx) => {
			// fragen: offen → anhaengen
			const f = await aufbau(tx, { modus: 'fragen' });
			await anwenden(tx, f.a.k, f.bonId, { 1: f.zielId }, true);
			await anwenden(tx, f.a.k, f.bonId, { 2: f.zielId }, false);
			const offen = await zielBons(tx, f.zielId);
			expect(offen).toHaveLength(1);
			expect(offen[0].totalGrossCents).toBe(229 + 119 - 20);
			const zz = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, offen[0].id)).orderBy(asc(receiptItems.lineNo));
			expect(zz.map((z) => [z.lineNo, z.rawText, z.appliesToLine])).toEqual([
				[1, 'Milch', null],
				[2, 'Brot', null],
				[3, 'Rabatt', 2]
			]);
			expect(await pruefregel(tx, f.bonId)).toBe(1000);
			// direkt: angenommen waechst nie
			const d = await aufbau(tx, { modus: 'direkt' });
			await anwenden(tx, d.a.k, d.bonId, { 1: d.zielId }, true);
			await anwenden(tx, d.a.k, d.bonId, { 4: d.zielId }, false);
			const zwei = await zielBons(tx, d.zielId);
			expect(zwei.map((z) => z.totalGrossCents).sort()).toEqual([229, 672]);
			expect(await pruefregel(tx, d.bonId)).toBe(1000);
		}));

	it('Review Focus 3: Vormerkung an X, Verbindung vor Bestätigen weg → nichts an X, weggefallen = [X]', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx);
			await anwenden(tx, a.k, bonId, { 1: zielId }, false);
			// Die Verbindung verschwindet zwischen Laden und Bestaetigen (Wettlauf, ohne Trennen-Aufraeumen).
			await tx.delete(haushaltVerbindungen).where(eq(haushaltVerbindungen.anHouseholdId, zielId));
			const e = await anwenden(tx, a.k, bonId, {}, true);
			expect(e).toEqual({ abgeschickt: [], weggefallen: [ZIEL_NAME] });
			expect(await zielBons(tx, zielId)).toHaveLength(0);
			const [z1] = await tx.select().from(receiptItems).where(and(eq(receiptItems.receiptId, bonId), eq(receiptItems.lineNo, 1)));
			expect(z1).toMatchObject({ fuerHouseholdId: null, zuordnungId: null });
			const [kopf] = await tx.select({ s: receipts.status }).from(receipts).where(eq(receipts.id, bonId));
			expect(kopf.s).toBe('confirmed');
		}));

	it('neue Vormerkung an einen nicht verbundenen Haushalt → 400, nichts geschrieben', () =>
		zurueckgerollt(async (tx) => {
			const { a, bonId } = await aufbau(tx);
			const [fremd] = await tx.insert(households).values({ name: 'Haushalt Musterhaus', slug: `test-${randomUUID()}` }).returning({ id: households.id });
			const fehler = await tx.transaction((innen) => anwenden(innen as Tx, a.k, bonId, { 1: fremd.id }, true)).catch((e) => e);
			expect(fehler).toBeInstanceOf(ZuordnungAbgewiesen);
			expect(fehler).toMatchObject({ status: 400, message: 'Mit diesem Haushalt ist dein Haushalt nicht verbunden.' });
			expect(await zielBons(tx, fremd.id)).toHaveLength(0);
		}));

	it('Bon-Scanner (ohne zuordnen) → 403; Vormerkung an einem Ziel-Bon → 400', () =>
		zurueckgerollt(async (tx) => {
			const { a, zielId, bonId } = await aufbau(tx);
			const scanner = { ...a.k, rolle: 'bon_scanner' as const };
			const f403 = await tx.transaction((innen) => anwenden(innen as Tx, scanner, bonId, { 1: zielId }, false)).catch((e) => e);
			expect(f403).toMatchObject({ status: 403 });
			// Ziel-Bon erzeugen und dort weiterreichen wollen
			await anwenden(tx, a.k, bonId, { 4: zielId }, true);
			const [ziel] = await zielBons(tx, zielId);
			const zielK = { haushaltId: zielId, nutzerId: a.nutzerId, rolle: 'besitzer' as const };
			const weiter = await tx
				.transaction((innen) => anwenden(innen as Tx, zielK, ziel.id, { 1: a.haushaltId }, false))
				.catch((e) => e);
			// A und das Ziel SIND verbunden — abgewiesen wird, weil es ein Ziel-Bon ist (keine Ketten).
			expect(weiter).toMatchObject({ status: 400, message: 'Positionen eines Bons, der von einem anderen Haushalt kam, lassen sich nicht weiterreichen.' });
			expect(await tx.select({ n: sql<number>`count(*)::int` }).from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, ziel.id))).toEqual([{ n: 0 }]);
		}));
});
