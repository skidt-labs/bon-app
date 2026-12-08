/**
 * Gelernte Regeln je Haushalt (0.16.0, Migration 0037). `lerneAusKorrektur` schreibt ueber
 * die globale Verbindung, nicht ueber eine Test-Transaktion — deshalb eigene Haushalte mit
 * Test-Slug und Aufraeumen im `finally` (Haushalt loeschen nimmt Produkte und Regeln mit).
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/kategorien/lernen.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { households, merchants, categories, productAliases, products } from '$lib/server/db/schema';
import { lerneAusKorrektur } from './lernen';
import { aliasKandidatenQuery } from './kaskade';
import { normalisiereRohtext } from './normalisieren';

const AN = process.env.RUN_DB_TESTS === '1';

async function mitZweiHaushalten(f: (a: string, b: string, haendler: string, x: string, y: string) => Promise<void>) {
	const [a] = await db.insert(households).values({ name: 'Haushalt A', slug: `test-${randomUUID()}` }).returning({ id: households.id });
	const [b] = await db.insert(households).values({ name: 'Haushalt B', slug: `test-${randomUUID()}` }).returning({ id: households.id });
	const [m] = await db.insert(merchants).values({ name: 'Markt Musterstadt', normalizedName: `test-${randomUUID()}` }).returning({ id: merchants.id });
	const [x, y] = await db.select({ id: categories.id }).from(categories).limit(2);
	try {
		await f(a.id, b.id, m.id, x.id, y.id);
	} finally {
		await db.delete(households).where(inArray(households.id, [a.id, b.id]));
		await db.delete(merchants).where(eq(merchants.id, m.id));
	}
}

describe.skipIf(!AN)('lerneAusKorrektur je Haushalt', () => {
	it('zwei Haushalte lernen denselben Text beim selben Haendler, keiner verliert seine Regel', () =>
		mitZweiHaushalten(async (a, b, haendler, x, y) => {
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: true });
			await lerneAusKorrektur({ householdId: b, merchantId: haendler, rawText: 'BUTTER', categoryId: y, ueberschreiben: true });
			const schluessel = normalisiereRohtext('BUTTER');
			expect((await aliasKandidatenQuery(schluessel, a)).map((t) => t.categoryId)).toEqual([x]);
			expect((await aliasKandidatenQuery(schluessel, b)).map((t) => t.categoryId)).toEqual([y]);
			const regeln = await db.select({ hits: productAliases.hits }).from(productAliases).where(inArray(productAliases.householdId, [a, b]));
			expect(regeln.map((r) => r.hits)).toEqual([1, 1]);
		}));

	it('zweimal im selben Haushalt zaehlt hits hoch', () =>
		mitZweiHaushalten(async (a, _b, haendler, x) => {
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: true });
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: true });
			const regeln = await db.select({ hits: productAliases.hits }).from(productAliases).where(eq(productAliases.householdId, a));
			expect(regeln.map((r) => r.hits)).toEqual([2]);
		}));
});

describe.skipIf(!AN)('lerneAusKorrektur: Hand-Änderung überschreibt, Bestätigen ergänzt nur (Erkennung optimieren)', () => {
	const schluessel = normalisiereRohtext('BUTTER');
	const produktKategorie = async (h: string) =>
		(await db.select({ k: products.defaultCategoryId }).from(products).where(eq(products.householdId, h))).map((p) => p.k);

	it('Hand-Änderung setzt die Kategorie des vorhandenen Produkts um', () =>
		mitZweiHaushalten(async (a, _b, haendler, x, y) => {
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: true });
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: y, ueberschreiben: true });
			expect(await produktKategorie(a)).toEqual([y]);
			expect((await aliasKandidatenQuery(schluessel, a)).map((t) => t.categoryId)).toEqual([y]);
		}));

	it('Bestätigen ohne Änderung legt eine fehlende Regel an', () =>
		mitZweiHaushalten(async (a, _b, haendler, x) => {
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: false });
			expect((await aliasKandidatenQuery(schluessel, a)).map((t) => t.categoryId)).toEqual([x]);
		}));

	it('Bestätigen ohne Änderung überschreibt keine vorhandene Regel', () =>
		mitZweiHaushalten(async (a, _b, haendler, x, y) => {
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: x, ueberschreiben: true });
			await lerneAusKorrektur({ householdId: a, merchantId: haendler, rawText: 'BUTTER', categoryId: y, ueberschreiben: false });
			expect(await produktKategorie(a)).toEqual([x]);
			expect((await aliasKandidatenQuery(schluessel, a)).map((t) => t.categoryId)).toEqual([x]);
			const regeln = await db.select({ hits: productAliases.hits }).from(productAliases).where(eq(productAliases.householdId, a));
			expect(regeln.map((r) => r.hits)).toEqual([1]);
		}));
});
