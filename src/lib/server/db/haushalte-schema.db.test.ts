/**
 * Haushalte Release 1, Migration 0037 (Entwurf 2026-12-04-haushalte): mehrere Haushalte je
 * Mensch, hoechstens ein Standard, Stichwort, gelernte Regeln je Haushalt, aktiver Haushalt
 * an der Sitzung. Hinter RUN_DB_TESTS=1, nur gegen bon_test, alles zurueckgerollt.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/db/haushalte-schema.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { households, householdMembers, users, sessions, products, productAliases, merchants } from './schema';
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

async function haushalt(tx: Tx, stichwort: string | null = null): Promise<string> {
	const [h] = await tx
		.insert(households)
		.values({ name: 'Haushalt Musterstadt', slug: `test-${randomUUID()}`, stichwort })
		.returning({ id: households.id });
	return h.id;
}

describe.skipIf(!AN)('Schema Haushalte (0037)', () => {
	it('ein Mensch in zwei Haushalten ist erlaubt', () =>
		zurueckgerollt(async (tx) => {
			const { nutzerId } = await testHaushalt(tx);
			const zweiter = await haushalt(tx);
			expect(await verstoss(tx, (i) => i.insert(householdMembers).values({ householdId: zweiter, userId: nutzerId, rolle: 'mitglied' }))).toBe('kein Fehler');
		}));

	it('zweimal derselbe Haushalt wird abgewiesen', () =>
		zurueckgerollt(async (tx) => {
			const { haushaltId, nutzerId } = await testHaushalt(tx);
			expect(await verstoss(tx, (i) => i.insert(householdMembers).values({ householdId: haushaltId, userId: nutzerId, rolle: 'mitglied' }))).toBe(
				'household_members_haushalt_nutzer_unique'
			);
		}));

	it('zwei Standard-Mitgliedschaften werden abgewiesen', () =>
		zurueckgerollt(async (tx) => {
			const { nutzerId } = await testHaushalt(tx);
			const zweiter = await haushalt(tx);
			expect(
				await verstoss(tx, (i) => i.insert(householdMembers).values({ householdId: zweiter, userId: nutzerId, rolle: 'mitglied', standard: true }))
			).toBe('household_members_ein_standard');
		}));

	it.each([
		['hs-1', 'kein Fehler'],
		['privat', 'households_stichwort_form'],
		['A', 'households_stichwort_form'],
		['mit leer', 'households_stichwort_form']
	])('Stichwort %s → %s', (wort, erwartet) =>
		zurueckgerollt(async (tx) => {
			expect(await verstoss(tx, (i) => haushalt(i, wort))).toBe(erwartet);
		}));

	it('dieselbe Regel in zwei Haushalten geht, im selben Haushalt nicht', () =>
		zurueckgerollt(async (tx) => {
			const [m] = await tx.insert(merchants).values({ name: 'Markt Musterstadt', normalizedName: `markt-${randomUUID()}` }).returning({ id: merchants.id });
			const regel = async (i: Tx, householdId: string) => {
				const [p] = await i.insert(products).values({ householdId, canonicalName: 'Butter' }).returning({ id: products.id });
				await i.insert(productAliases).values({ householdId, productId: p.id, merchantId: m.id, rawTextNormalized: 'butter' });
			};
			const a = await haushalt(tx);
			const b = await haushalt(tx);
			await regel(tx, a);
			expect(await verstoss(tx, (i) => regel(i, b))).toBe('kein Fehler');
			expect(await verstoss(tx, (i) => regel(i, a))).toBe('product_aliases_haushalt_merchant_text_unique');
		}));

	it('Sitzung verliert ihren Haushalt beim Loeschen', () =>
		zurueckgerollt(async (tx) => {
			const { nutzerId } = await testHaushalt(tx);
			const weg = await haushalt(tx);
			const id = `test-${randomUUID()}`;
			await tx.insert(sessions).values({ id, userId: nutzerId, expiresAt: new Date(Date.now() + 60_000), haushaltId: weg });
			await tx.delete(households).where(eq(households.id, weg));
			const [s] = await tx.select({ h: sessions.haushaltId }).from(sessions).where(eq(sessions.id, id));
			expect(s.h).toBeNull();
		}));

	it('testHaushalt legt einen Besitzer mit Standard an', () =>
		zurueckgerollt(async (tx) => {
			const { nutzerId } = await testHaushalt(tx);
			const [m] = await tx.select().from(householdMembers).where(eq(householdMembers.userId, nutzerId));
			expect([m.rolle, m.standard]).toEqual(['besitzer', true]);
			expect((await tx.select().from(users).where(eq(users.id, nutzerId))).length).toBe(1);
		}));
});
