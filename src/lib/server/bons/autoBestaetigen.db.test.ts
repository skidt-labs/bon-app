import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { receipts, receiptItems, households, merchants, categories } from '$lib/server/db/schema';
import { testHaushalt, zurueckgerollt, type Tx } from '$lib/server/db/testdaten';
import { autoBestaetigen, autoStandLesen } from './autoBestaetigen';

/**
 * Regel B gegen die Test-Datenbank, hinter RUN_DB_TESTS=1, zurueckgerollt:
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/bons/autoBestaetigen.db.test.ts
 */
const AUS = process.env.RUN_DB_TESTS !== '1';

type Opt = { an?: boolean; status?: 'review' | 'confirmed' | 'verworfen'; quelle?: 'rule' | 'llm'; privat?: boolean; bekannt?: boolean };

async function aufbau(tx: Tx, o: Opt = {}) {
	const { k } = await testHaushalt(tx);
	await tx.update(households).set({ autoBestaetigen: o.an ?? true }).where(eq(households.id, k.haushaltId));
	const [m] = await tx.insert(merchants).values({ name: 'Musterladen', normalizedName: `musterladen ${randomUUID()}` }).returning({ id: merchants.id });
	const [kat] = await tx.select({ id: categories.id }).from(categories).limit(1);
	const bon = (werte: Partial<typeof receipts.$inferInsert>) =>
		tx
			.insert(receipts)
			.values({
				householdId: k.haushaltId,
				uploadedBy: k.nutzerId,
				imagePath: 'test/auto-nicht-da.webp',
				thumbPath: 'test/auto-nicht-da.thumb.webp',
				merchantId: m.id,
				merchantNameRaw: 'Musterladen',
				purchasedAt: new Date('2026-12-07T09:15:00Z'),
				totalGrossCents: 349,
				...werte
			})
			.returning({ id: receipts.id })
			.then(([b]) => b.id);
	// Ein früher von einem Menschen bestätigter Bon desselben Händlers: der Händler ist bekannt.
	if (o.bekannt ?? true) await bon({ status: 'confirmed', confirmedAt: new Date('2026-12-01T10:00:00Z'), confirmedBy: k.nutzerId });
	const id = await bon({ status: o.status ?? 'review', needsReviewReason: null, privatGewuenscht: o.privat ?? false });
	await tx.insert(receiptItems).values({
		receiptId: id,
		lineNo: 1,
		rawText: 'Vollkornbrot',
		lineType: 'article',
		totalPriceCents: 349,
		categoryId: kat.id,
		categorySource: o.quelle ?? 'rule',
		confidence: 100
	});
	const lies = async () => (await tx.select().from(receipts).where(eq(receipts.id, id)))[0];
	return { id, lies, kat: kat.id };
}

describe.skipIf(AUS)('autoBestaetigen gegen die echte Datenbank', () => {
	it('sauberer Bon wird bestätigt (auto_bestaetigt, confirmed_by null, geteilt)', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx);
			expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: true, grund: null });
			const b = await lies();
			expect(b.status).toBe('confirmed');
			expect(b.autoBestaetigt).toBe(true);
			expect(b.confirmedBy).toBeNull();
			expect(b.confirmedAt).not.toBeNull();
			expect(b.sichtbarkeit).toBe('geteilt');
		});
	});

	it('Schalter aus → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx, { an: false });
			expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: false, grund: 'aus' });
			expect((await lies()).status).toBe('review');
		});
	});

	it("Status schon confirmed/verworfen → nichts geändert, grund 'status'", async () => {
		await zurueckgerollt(async (tx) => {
			for (const status of ['confirmed', 'verworfen'] as const) {
				const { id, lies } = await aufbau(tx, { status });
				const vorher = await lies();
				expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: false, grund: 'status' });
				expect(await lies()).toEqual(vorher);
			}
		});
	});

	it('llm-Kategorie → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx, { quelle: 'llm' });
			expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: false, grund: 'kategorie' });
			expect((await lies()).status).toBe('review');
		});
	});

	it('privat_gewuenscht → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx, { privat: true });
			expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: false, grund: 'privat' });
			expect((await lies()).status).toBe('review');
		});
	});

	it('Händler noch nie von einem Menschen bestätigt → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx, { bekannt: false });
			expect(await autoBestaetigen(id, tx as never)).toEqual({ bestaetigt: false, grund: 'haendler' });
			expect((await lies()).status).toBe('review');
		});
	});

	it('ein Mensch hat nach dem Speichern den Kopf geändert → bleibt review (Stand des Workers gilt)', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies } = await aufbau(tx);
			const stand = await autoStandLesen(id, tx as never);
			await tx.update(receipts).set({ totalGrossCents: 999 }).where(eq(receipts.id, id));
			expect(await autoBestaetigen(id, tx as never, stand)).toEqual({ bestaetigt: false, grund: 'status' });
			expect((await lies()).status).toBe('review');
		});
	});

	it('ein Mensch hat eine Zeile gelöscht → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			const { id, lies, kat } = await aufbau(tx);
			await tx.insert(receiptItems).values({ receiptId: id, lineNo: 2, rawText: 'Milch', lineType: 'article', totalPriceCents: 99, categoryId: kat, categorySource: 'rule', confidence: 100 });
			const stand = await autoStandLesen(id, tx as never);
			await tx.delete(receiptItems).where(eq(receiptItems.lineNo, 2));
			expect(await autoBestaetigen(id, tx as never, stand)).toEqual({ bestaetigt: false, grund: 'status' });
			expect((await lies()).status).toBe('review');
		});
	});

	it('eine von Hand korrigierte oder einsortierte Zeile → bleibt review', async () => {
		await zurueckgerollt(async (tx) => {
			for (const spur of [{ corrected: true }, { categorySource: 'manual' as const }]) {
				const { id, lies } = await aufbau(tx);
				await tx.update(receiptItems).set(spur).where(eq(receiptItems.receiptId, id));
				expect((await autoBestaetigen(id, tx as never)).bestaetigt).toBe(false);
				expect((await lies()).status).toBe('review');
			}
		});
	});

	it('wirft nie: unbekannte Id → bestaetigt false', async () => {
		await zurueckgerollt(async (tx) => {
			expect(await autoBestaetigen(randomUUID(), tx as never)).toEqual({ bestaetigt: false, grund: 'status' });
		});
	});
});
