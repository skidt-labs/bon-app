/**
 * Aktiver Haushalt an der Sitzung (0.16.0, Entwurf 2026-12-04-haushalte, Ansatz A).
 * `validateSession` und `haushaltWechseln` arbeiten auf der globalen Verbindung, nicht in
 * einer Test-Transaktion — deshalb echte Zeilen mit Test-Tag und Aufraeumen im afterAll.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/auth/session.db.test.ts
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { households, users, householdMembers, sessions } from '../db/schema';
import { createSession, validateSession } from './session';
import { haushaltWechseln } from '$lib/server/haushalt/mitglieder';
import type { Rolle } from '$lib/server/haushalt/mitglieder';

const RUN = process.env.RUN_DB_TESTS === '1';
const nutzerIds: string[] = [];
const haushaltIds: string[] = [];

afterAll(async () => {
	if (!RUN) return;
	if (nutzerIds.length) await db.delete(users).where(inArray(users.id, nutzerIds));
	if (haushaltIds.length) await db.delete(households).where(inArray(households.id, haushaltIds));
});

async function nutzer(): Promise<string> {
	const [u] = await db
		.insert(users)
		.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' })
		.returning({ id: users.id });
	nutzerIds.push(u.id);
	return u.id;
}

async function haushalt(): Promise<string> {
	const [h] = await db.insert(households).values({ name: 'Haushalt Musterstadt', slug: `test-${randomUUID()}` }).returning({ id: households.id });
	haushaltIds.push(h.id);
	return h.id;
}

async function mitglied(userId: string, householdId: string, rolle: Rolle, standard = false, beigetretenAm?: Date) {
	await db.insert(householdMembers).values({ householdId, userId, rolle, standard, ...(beigetretenAm ? { beigetretenAm } : {}) });
}

describe.skipIf(!RUN)('validateSession mit mehreren Haushalten (live)', () => {
	it('ohne haushalt_id gilt der Standardhaushalt', async () => {
		const u = await nutzer();
		const a = await haushalt();
		const b = await haushalt();
		await mitglied(u, a, 'mitglied', false, new Date('2026-01-01'));
		await mitglied(u, b, 'verwalter', true);
		const s = await createSession(u);
		expect(await validateSession(s.id)).toMatchObject({ householdId: b, rolle: 'verwalter' });
	});

	it('nach dem Wechsel liefert die Sitzung Haushalt und Rolle des neuen Haushalts', async () => {
		const u = await nutzer();
		const a = await haushalt();
		const b = await haushalt();
		await mitglied(u, a, 'besitzer', true);
		await mitglied(u, b, 'bon_scanner');
		const s = await createSession(u);
		expect(await haushaltWechseln(s.id, u, b)).toBe('ok');
		expect(await validateSession(s.id)).toMatchObject({ householdId: b, rolle: 'bon_scanner' });
	});

	it("Wechsel in einen fremden Haushalt: 'kein-mitglied', Sitzung unveraendert", async () => {
		const u = await nutzer();
		const a = await haushalt();
		const fremd = await haushalt();
		await mitglied(u, a, 'besitzer', true);
		const s = await createSession(u);
		expect(await haushaltWechseln(s.id, u, fremd)).toBe('kein-mitglied');
		const [zeile] = await db.select({ h: sessions.haushaltId }).from(sessions).where(eq(sessions.id, s.id));
		expect(zeile.h).toBeNull();
		expect(await validateSession(s.id)).toMatchObject({ householdId: a });
	});

	it("Haushalts-Id, die keine UUID ist: 'kein-mitglied' statt Datenbankfehler", async () => {
		const u = await nutzer();
		const a = await haushalt();
		await mitglied(u, a, 'besitzer', true);
		const s = await createSession(u);
		expect(await haushaltWechseln(s.id, u, 'kein-haushalt')).toBe('kein-mitglied');
	});

	it('fremde Sitzung laesst sich nicht umstellen', async () => {
		const u = await nutzer();
		const andere = await nutzer();
		const a = await haushalt();
		const b = await haushalt();
		await mitglied(u, a, 'besitzer', true);
		await mitglied(andere, a, 'besitzer', true);
		await mitglied(andere, b, 'besitzer');
		const s = await createSession(u);
		expect(await haushaltWechseln(s.id, andere, b)).toBe('kein-mitglied');
		expect(await validateSession(s.id)).toMatchObject({ householdId: a });
	});

	it('Mitgliedschaft im aktiven Haushalt entfernt → naechster validateSession liefert den Standardhaushalt', async () => {
		const u = await nutzer();
		const a = await haushalt();
		const b = await haushalt();
		await mitglied(u, a, 'besitzer', true);
		await mitglied(u, b, 'mitglied');
		const s = await createSession(u);
		await haushaltWechseln(s.id, u, b);
		await db.delete(householdMembers).where(and(eq(householdMembers.userId, u), eq(householdMembers.householdId, b)));
		expect(await validateSession(s.id)).toMatchObject({ householdId: a, rolle: 'besitzer' });
	});

	it('ohne Standard-Mitgliedschaft faellt sie auf die aelteste zurueck', async () => {
		const u = await nutzer();
		const a = await haushalt();
		const b = await haushalt();
		await mitglied(u, b, 'mitglied', false, new Date('2026-06-01'));
		await mitglied(u, a, 'verwalter', false, new Date('2026-01-01'));
		const s = await createSession(u);
		expect(await validateSession(s.id)).toMatchObject({ householdId: a, rolle: 'verwalter' });
	});

	it('ohne jede Mitgliedschaft keine Sitzung', async () => {
		const u = await nutzer();
		const s = await createSession(u);
		expect(await validateSession(s.id)).toBeNull();
	});
});
