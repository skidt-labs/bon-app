/**
 * Haushalt einstellen, austreten, loeschen (0.16.0). Die Funktionen arbeiten auf der
 * globalen Verbindung → echte Zeilen mit Test-Tag und Aufraeumen im afterAll.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/haushalt/haushalt.db.test.ts
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { households, users, householdMembers, receipts } from '../db/schema';
import { austreten, haushaltUmbenennen, stichwortSetzen, autoBestaetigenSetzen, haushaltLoeschenWennLeer } from './haushalt';
import { KeineBerechtigung } from '../zugriff/faehigkeiten';
import type { Rolle } from './mitglieder';
import type { Zugriffskontext } from '../zugriff/kontext';

const RUN = process.env.RUN_DB_TESTS === '1';
const haushaltIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
	if (!RUN) return;
	if (haushaltIds.length) await db.delete(receipts).where(inArray(receipts.householdId, haushaltIds));
	if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
	if (haushaltIds.length) await db.delete(households).where(inArray(households.id, haushaltIds));
});

async function haushalt(): Promise<string> {
	const [h] = await db.insert(households).values({ name: 'Haushalt Musterstadt', slug: `test-${randomUUID()}` }).returning({ id: households.id });
	haushaltIds.push(h.id);
	return h.id;
}

async function mitglied(h: string, rolle: Rolle): Promise<Zugriffskontext> {
	const [u] = await db
		.insert(users)
		.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' })
		.returning({ id: users.id });
	userIds.push(u.id);
	await db.insert(householdMembers).values({ householdId: h, userId: u.id, rolle });
	return { haushaltId: h, nutzerId: u.id, rolle };
}

async function mitgliedschaften(userId: string) {
	return db.select({ h: householdMembers.householdId }).from(householdMembers).where(eq(householdMembers.userId, userId));
}

describe.skipIf(!RUN)('austreten (live)', () => {
	it("als letzter Besitzer → 'letzter-besitzer', Mitgliedschaft bleibt", async () => {
		const h = await haushalt();
		const b = await mitglied(h, 'besitzer');
		await mitglied(h, 'verwalter');
		expect(await austreten(b)).toBe('letzter-besitzer');
		expect(await mitgliedschaften(b.nutzerId)).toHaveLength(1);
	});

	it("als letzte Leitung eines Haushalts ohne Besitzer → 'letzte-leitung'", async () => {
		const h = await haushalt();
		const v = await mitglied(h, 'verwalter');
		await mitglied(h, 'mitglied');
		expect(await austreten(v)).toBe('letzte-leitung');
	});

	it('als Mitglied → ok, Mitgliedschaft weg', async () => {
		const h = await haushalt();
		await mitglied(h, 'besitzer');
		const m = await mitglied(h, 'mitglied');
		expect(await austreten(m)).toBe('ok');
		expect(await mitgliedschaften(m.nutzerId)).toHaveLength(0);
	});
});

describe.skipIf(!RUN)('austreten aus dem Standardhaushalt (live)', () => {
	it('die aelteste verbliebene Mitgliedschaft wird Standard', async () => {
		const h1 = await haushalt();
		const h2 = await haushalt();
		const h3 = await haushalt();
		await mitglied(h1, 'besitzer');
		const m = await mitglied(h1, 'mitglied');
		await db.update(householdMembers).set({ standard: true }).where(eq(householdMembers.userId, m.nutzerId));
		await db.insert(householdMembers).values([
			{ householdId: h3, userId: m.nutzerId, rolle: 'mitglied', beigetretenAm: new Date('2026-06-01') },
			{ householdId: h2, userId: m.nutzerId, rolle: 'mitglied', beigetretenAm: new Date('2026-01-01') }
		]);
		expect(await austreten(m)).toBe('ok');
		const rest = await db
			.select({ h: householdMembers.householdId, s: householdMembers.standard })
			.from(householdMembers)
			.where(eq(householdMembers.userId, m.nutzerId));
		expect(rest.filter((r) => r.s).map((r) => r.h)).toEqual([h2]);
	});
});

describe.skipIf(!RUN)('Haushalt einstellen (live)', () => {
	it("stichwortSetzen: 'privat' und Unsinn 'ungueltig', doppelt 'vergeben', null loescht", async () => {
		const h1 = await haushalt();
		const h2 = await haushalt();
		const b1 = await mitglied(h1, 'besitzer');
		const b2 = await mitglied(h2, 'besitzer');
		const wort = `t${randomUUID().slice(0, 8)}`;
		expect(await stichwortSetzen(b1, 'privat')).toBe('ungueltig');
		expect(await stichwortSetzen(b1, 'mit leer')).toBe('ungueltig');
		expect(await stichwortSetzen(b1, ` ${wort.toUpperCase()} `)).toBe('ok');
		const [z] = await db.select({ s: households.stichwort }).from(households).where(eq(households.id, h1));
		expect(z.s).toBe(wort);
		expect(await stichwortSetzen(b2, wort)).toBe('vergeben');
		expect(await stichwortSetzen(b1, null)).toBe('ok');
		const [y] = await db.select({ s: households.stichwort }).from(households).where(eq(households.id, h1));
		expect(y.s).toBeNull();
	});

	it('nur der Besitzer darf Stichwort und Name aendern', async () => {
		const h = await haushalt();
		const v = await mitglied(h, 'verwalter');
		await expect(stichwortSetzen(v, 'abc')).rejects.toThrow(KeineBerechtigung);
		await expect(haushaltUmbenennen(v, 'Neu')).rejects.toThrow(KeineBerechtigung);
	});

	it("haushaltUmbenennen: leer → 'ungueltig', sonst ok", async () => {
		const h = await haushalt();
		const b = await mitglied(h, 'besitzer');
		expect(await haushaltUmbenennen(b, '   ')).toBe('ungueltig');
		expect(await haushaltUmbenennen(b, '  Haushalt Beispielweg ')).toBe('ok');
		const [z] = await db.select({ n: households.name }).from(households).where(eq(households.id, h));
		expect(z.n).toBe('Haushalt Beispielweg');
	});
});

describe.skipIf(!RUN)('haushaltLoeschenWennLeer (live)', () => {
	it("mit Bon 'nicht-leer', leer 'ok'", async () => {
		const h = await haushalt();
		const b = await mitglied(h, 'besitzer');
		await db.insert(receipts).values({ householdId: h, uploadedBy: b.nutzerId, imagePath: 'x', thumbPath: 'y' });
		expect(await haushaltLoeschenWennLeer(b)).toBe('nicht-leer');
		await db.delete(receipts).where(eq(receipts.householdId, h));
		expect(await haushaltLoeschenWennLeer(b)).toBe('ok');
		const [weg] = await db.select({ id: households.id }).from(households).where(eq(households.id, h));
		expect(weg).toBeUndefined();
	});

	it("mit weiterem Mitglied 'nicht-leer'", async () => {
		const h = await haushalt();
		const b = await mitglied(h, 'besitzer');
		await mitglied(h, 'mitglied');
		expect(await haushaltLoeschenWennLeer(b)).toBe('nicht-leer');
	});

	it('als Verwalter KeineBerechtigung', async () => {
		const h = await haushalt();
		const v = await mitglied(h, 'verwalter');
		await expect(haushaltLoeschenWennLeer(v)).rejects.toThrow(KeineBerechtigung);
	});
});

describe.skipIf(!RUN)('autoBestaetigenSetzen (Regel B, Schalter je Haushalt)', () => {
	it('Mitglied → KeineBerechtigung, Schalter bleibt aus', async () => {
		const h = await haushalt();
		const k = await mitglied(h, 'mitglied');
		await expect(autoBestaetigenSetzen(k, true)).rejects.toBeInstanceOf(KeineBerechtigung);
		const [z] = await db.select({ an: households.autoBestaetigen }).from(households).where(eq(households.id, h));
		expect(z.an).toBe(false);
	});

	it('Verwalter schaltet an und wieder aus', async () => {
		const h = await haushalt();
		const k = await mitglied(h, 'verwalter');
		await autoBestaetigenSetzen(k, true);
		const lies = async () => (await db.select({ an: households.autoBestaetigen }).from(households).where(eq(households.id, h)))[0].an;
		expect(await lies()).toBe(true);
		await autoBestaetigenSetzen(k, false);
		expect(await lies()).toBe(false);
	});
});
