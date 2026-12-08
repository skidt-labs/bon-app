/**
 * Mehrere Mitgliedschaften je Mensch (0.16.0). Globale Verbindung → echte Zeilen mit
 * Aufraeumen im afterAll.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/haushalt/mitglieder.db.test.ts
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { households, users, householdMembers } from '$lib/server/db/schema';
import { mitgliedschaftenLaden, standardSetzen } from './mitglieder';

const RUN = process.env.RUN_DB_TESTS === '1';
const nutzerIds: string[] = [];
const haushaltIds: string[] = [];

afterAll(async () => {
	if (!RUN) return;
	if (nutzerIds.length) await db.delete(users).where(inArray(users.id, nutzerIds));
	if (haushaltIds.length) await db.delete(households).where(inArray(households.id, haushaltIds));
});

async function anlegen(namen: string[]) {
	const [u] = await db
		.insert(users)
		.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' })
		.returning({ id: users.id });
	nutzerIds.push(u.id);
	const ids: string[] = [];
	for (const name of namen) {
		const [h] = await db.insert(households).values({ name, slug: `test-${randomUUID()}` }).returning({ id: households.id });
		haushaltIds.push(h.id);
		ids.push(h.id);
	}
	return { u: u.id, ids };
}

describe.skipIf(!RUN)('Mitgliedschaften (live)', () => {
	it('mitgliedschaftenLaden: Standard zuerst, dann nach Name', async () => {
		const { u, ids } = await anlegen(['Zeta', 'Alpha', 'Mitte']);
		await db.insert(householdMembers).values([
			{ householdId: ids[0], userId: u, rolle: 'mitglied' },
			{ householdId: ids[1], userId: u, rolle: 'verwalter' },
			{ householdId: ids[2], userId: u, rolle: 'besitzer', standard: true }
		]);
		expect(await mitgliedschaftenLaden(u)).toEqual([
			{ householdId: ids[2], name: 'Mitte', rolle: 'besitzer', standard: true },
			{ householdId: ids[1], name: 'Alpha', rolle: 'verwalter', standard: false },
			{ householdId: ids[0], name: 'Zeta', rolle: 'mitglied', standard: false }
		]);
	});

	it('standardSetzen hinterlaesst genau einen Standard', async () => {
		const { u, ids } = await anlegen(['Eins', 'Zwei']);
		await db.insert(householdMembers).values([
			{ householdId: ids[0], userId: u, rolle: 'besitzer', standard: true },
			{ householdId: ids[1], userId: u, rolle: 'mitglied' }
		]);
		expect(await standardSetzen(u, ids[1])).toBe('ok');
		const zeilen = await db
			.select({ h: householdMembers.householdId, s: householdMembers.standard })
			.from(householdMembers)
			.where(eq(householdMembers.userId, u));
		expect(zeilen.filter((z) => z.s).map((z) => z.h)).toEqual([ids[1]]);
	});

	it("standardSetzen auf einen fremden Haushalt: 'kein-mitglied', alter Standard bleibt", async () => {
		const { u, ids } = await anlegen(['Eigen', 'Fremd']);
		await db.insert(householdMembers).values({ householdId: ids[0], userId: u, rolle: 'besitzer', standard: true });
		expect(await standardSetzen(u, ids[1])).toBe('kein-mitglied');
		expect(await standardSetzen(u, 'kein-haushalt')).toBe('kein-mitglied');
		const [z] = await db.select({ s: householdMembers.standard }).from(householdMembers).where(eq(householdMembers.userId, u));
		expect(z.s).toBe(true);
	});
});
