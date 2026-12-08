/**
 * Haushalte R2a, Migration 0038 (Entwurf 2026-12-07-haushalte-r2a): Verbindungen zwischen
 * Haushalten, Zuordnungen von Positionen, Bon ohne Bild. Hinter RUN_DB_TESTS=1, nur gegen
 * bon_test, alles zurueckgerollt.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/db/zuordnung-schema.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { households, receipts, haushaltVerbindungen, zuordnungen } from './schema';
import { zurueckgerollt, testHaushalt, type Tx } from './testdaten';
import { pgConstraint } from './fehler';

const AN = process.env.RUN_DB_TESTS === '1';

async function verstoss(tx: Tx, f: (innen: Tx) => Promise<unknown>): Promise<string | undefined> {
	const fehler = await tx.transaction((innen) => f(innen as Tx)).then(
		() => undefined,
		(e) => e
	);
	return fehler === undefined ? 'kein Fehler' : pgConstraint(fehler);
}

async function haushalt(tx: Tx): Promise<string> {
	const [h] = await tx
		.insert(households)
		.values({ name: 'Haushalt Beispiel', slug: `test-${randomUUID()}` })
		.returning({ id: households.id });
	return h.id;
}

async function bon(tx: Tx, householdId: string, uploadedBy: string, bild = true): Promise<string> {
	const [r] = await tx
		.insert(receipts)
		.values({
			householdId,
			uploadedBy,
			status: 'confirmed',
			totalGrossCents: 1000,
			imagePath: bild ? '2026/12/x.webp' : null,
			thumbPath: bild ? '2026/12/x.thumb.webp' : null
		})
		.returning({ id: receipts.id });
	return r.id;
}

describe.skipIf(!AN)('Schema Verbindungen und Zuordnungen (0038)', () => {
	it('Verbindung A→B und B→A gleichzeitig wird abgewiesen (Paar eindeutig)', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a } = await testHaushalt(tx);
			const b = await haushalt(tx);
			await tx.insert(haushaltVerbindungen).values({ vonHouseholdId: a, anHouseholdId: b });
			expect(await verstoss(tx, (i) => i.insert(haushaltVerbindungen).values({ vonHouseholdId: b, anHouseholdId: a }))).toBe(
				'haushalt_verbindungen_paar_unique'
			);
		}));

	it('Verbindung mit sich selbst wird abgewiesen', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a } = await testHaushalt(tx);
			expect(await verstoss(tx, (i) => i.insert(haushaltVerbindungen).values({ vonHouseholdId: a, anHouseholdId: a }))).toBe(
				'haushalt_verbindungen_nicht_selbst'
			);
		}));

	it('Vorgaben: angefragt, beide Eingaenge direkt, Preise nicht geteilt', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a } = await testHaushalt(tx);
			const b = await haushalt(tx);
			const [v] = await tx.insert(haushaltVerbindungen).values({ vonHouseholdId: a, anHouseholdId: b }).returning();
			expect(v).toMatchObject({ status: 'angefragt', vonEingang: 'direkt', anEingang: 'direkt', vonPreiseTeilen: false, anPreiseTeilen: false, verbundenAm: null });
		}));

	it('endgültiges Löschen des Quell-Bons setzt quelle_receipt_id auf null, Ziel-Bon bleibt', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a, nutzerId } = await testHaushalt(tx);
			const b = await haushalt(tx);
			const quelle = await bon(tx, a, nutzerId);
			const ziel = await bon(tx, b, nutzerId, false);
			const [z] = await tx
				.insert(zuordnungen)
				.values({ quelleReceiptId: quelle, vonHouseholdId: a, zielHouseholdId: b, zielReceiptId: ziel, status: 'angenommen', absenderUserId: nutzerId })
				.returning({ id: zuordnungen.id });
			await tx.update(receipts).set({ zuordnungId: z.id }).where(eq(receipts.id, ziel));
			await tx.delete(receipts).where(eq(receipts.id, quelle));
			const [nachher] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, z.id));
			expect(nachher.quelleReceiptId).toBeNull();
			expect(nachher.zielReceiptId).toBe(ziel);
			expect(await tx.select({ id: receipts.id }).from(receipts).where(eq(receipts.id, ziel))).toHaveLength(1);
		}));

	it('ein Ziel-Bon gehoert zu hoechstens einer Zuordnung', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a, nutzerId } = await testHaushalt(tx);
			const b = await haushalt(tx);
			const ziel = await bon(tx, b, nutzerId, false);
			const werte = { vonHouseholdId: a, zielHouseholdId: b, zielReceiptId: ziel, status: 'offen' as const, absenderUserId: nutzerId };
			await tx.insert(zuordnungen).values(werte);
			expect(await verstoss(tx, (i) => i.insert(zuordnungen).values(werte))).toBe('zuordnungen_ziel_receipt_id_unique');
		}));

	it('Bon ohne image_path lässt sich anlegen', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId: a, nutzerId } = await testHaushalt(tx);
			const id = await bon(tx, a, nutzerId, false);
			const [r] = await tx.select({ imagePath: receipts.imagePath, thumbPath: receipts.thumbPath }).from(receipts).where(eq(receipts.id, id));
			expect(r).toEqual({ imagePath: null, thumbPath: null });
		}));
});
