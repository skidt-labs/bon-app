import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { receipts, households, householdMembers, users } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt } from '$lib/server/db/testdaten';
import { einladungEinloesen, einladungPruefen } from '$lib/server/haushalt/einladungen';
import {
	haushalteUebersicht,
	nutzerUebersicht,
	haushaltAnlegen,
	betriebStichwortSetzen,
	betriebEinladungErzeugen
} from './verwaltung';

/**
 * Nur gegen die Test-Datenbank, in einer zurueckgerollten Transaktion:
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/betrieb/verwaltung.db.test.ts
 */
const AUS = process.env.RUN_DB_TESTS !== '1';

describe.skipIf(AUS)('haushalteUebersicht (zurueckgerollt)', () => {
	// 2.4 Vorschlag: die Gesamtzahl bleibt (sie sperrt das Loeschen), der Papierkorb steht daneben.
	it('nennt neben der Gesamtzahl die Bons im Papierkorb', async () => {
		await zurueckgerollt(async (tx) => {
			const { haushaltId, nutzerId } = await testHaushalt(tx);
			for (const status of ['confirmed', 'verworfen', 'verworfen'] as const) {
				await tx.insert(receipts).values({
					householdId: haushaltId,
					uploadedBy: nutzerId,
					imagePath: 'test/betrieb-nicht-da.webp',
					thumbPath: 'test/betrieb-nicht-da.thumb.webp',
					status,
					verworfenAm: status === 'verworfen' ? new Date() : null
				});
			}
			const zeile = (await haushalteUebersicht(tx as never)).find((h) => h.id === haushaltId);
			expect(zeile).toMatchObject({ mitglieder: 1, bons: 3, imPapierkorb: 2 });
		});
	});
});

describe.skipIf(AUS)('nutzerUebersicht und Stichwort (zurueckgerollt)', () => {
	it('Nutzer in zwei Haushalten erscheint einmal mit beiden Namen', async () => {
		await zurueckgerollt(async (tx) => {
			const { haushaltId, nutzerId } = await testHaushalt(tx);
			await tx.update(households).set({ name: 'Zweiter Haushalt' }).where(eq(households.id, haushaltId));
			const [h2] = await tx
				.insert(households)
				.values({ name: 'Erster Haushalt', slug: `test-${randomUUID()}` })
				.returning({ id: households.id });
			await tx.insert(householdMembers).values({ householdId: h2.id, userId: nutzerId, rolle: 'mitglied' });
			const zeilen = (await nutzerUebersicht(tx as never)).filter((z) => z.id === nutzerId);
			expect(zeilen).toHaveLength(1);
			expect(zeilen[0].haushalte).toBe('Erster Haushalt, Zweiter Haushalt');
		});
	});

	it('Stichwort setzen: ok, vergeben, ungueltig — und die Uebersicht nennt es', async () => {
		await zurueckgerollt(async (tx) => {
			const a = await testHaushalt(tx);
			const b = await testHaushalt(tx);
			const wort = `t${randomUUID().slice(0, 8)}`;
			expect(await betriebStichwortSetzen(a.haushaltId, ` ${wort.toUpperCase()} `, tx as never)).toBe('ok');
			expect(await betriebStichwortSetzen(b.haushaltId, wort, tx as never)).toBe('vergeben');
			expect(await betriebStichwortSetzen(b.haushaltId, 'privat', tx as never)).toBe('ungueltig');
			const zeile = (await haushalteUebersicht(tx as never)).find((h) => h.id === a.haushaltId);
			expect(zeile?.stichwort).toBe(wort);
			expect(await betriebStichwortSetzen(a.haushaltId, '', tx as never)).toBe('ok');
			expect((await haushalteUebersicht(tx as never)).find((h) => h.id === a.haushaltId)?.stichwort).toBeNull();
		});
	});
});

/**
 * Anlegen und Einloesen laufen ueber das globale `db` (einladungEinloesen oeffnet eine
 * eigene Transaktion) — darum echte Zeilen mit Kennung und Aufraeumen danach.
 */
describe.skipIf(AUS)('haushaltAnlegen und Einladungen (live, aufgeraeumt)', () => {
	const TAG = `betrieb-test-${randomUUID().slice(0, 8)}`;
	const haushaltIds: string[] = [];
	const nutzerIds: string[] = [];

	async function nutzer(): Promise<string> {
		const [u] = await db
			.insert(users)
			.values({ oidcSub: `${TAG}-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Testperson' })
			.returning({ id: users.id });
		nutzerIds.push(u.id);
		return u.id;
	}

	afterAll(async () => {
		if (nutzerIds.length) await db.delete(householdMembers).where(inArray(householdMembers.userId, nutzerIds));
		const alle = await db.select({ id: households.id }).from(households).where(eq(households.name, TAG));
		const ids = [...new Set([...haushaltIds, ...alle.map((h) => h.id)])];
		if (ids.length) await db.delete(households).where(inArray(households.id, ids));
		if (nutzerIds.length) await db.delete(users).where(inArray(users.id, nutzerIds));
	});

	it('anlegen mit zwei Rollen ergibt zwei einloesbare Einladungen, Betreiber ist kein Mitglied', async () => {
		const betreiber = await nutzer();
		const r = await haushaltAnlegen(TAG, null, ['besitzer', 'verwalter'], betreiber);
		if (typeof r === 'string') throw new Error(r);
		haushaltIds.push(r.householdId);
		expect(r.einladungen.map((e) => e.rolle)).toEqual(['besitzer', 'verwalter']);

		const [erika, max] = [await nutzer(), await nutzer()];
		expect(await einladungEinloesen(r.einladungen[0].token, erika)).toBe('ok');
		expect(await einladungEinloesen(r.einladungen[1].token, max)).toBe('ok');
		const mitglieder = await db
			.select({ userId: householdMembers.userId, rolle: householdMembers.rolle })
			.from(householdMembers)
			.where(eq(householdMembers.householdId, r.householdId));
		expect(mitglieder).toHaveLength(2);
		expect(mitglieder.find((m) => m.userId === erika)?.rolle).toBe('besitzer');
		expect(mitglieder.find((m) => m.userId === max)?.rolle).toBe('verwalter');
		expect(mitglieder.some((m) => m.userId === betreiber)).toBe(false);
	});

	it("Stichwort 'privat' → 'ungueltig' und nichts angelegt", async () => {
		const betreiber = await nutzer();
		expect(await haushaltAnlegen(TAG, 'privat', ['besitzer'], betreiber)).toBe('ungueltig');
		const da = await db.select({ id: households.id }).from(households).where(eq(households.name, TAG));
		expect(da.map((h) => h.id)).toEqual(haushaltIds);
	});

	it('Einladung fuer bestehenden Haushalt', async () => {
		const betreiber = await nutzer();
		const r = await haushaltAnlegen(TAG, null, [], betreiber);
		if (typeof r === 'string') throw new Error(r);
		haushaltIds.push(r.householdId);
		expect(r.einladungen).toEqual([]);
		const e = await betriebEinladungErzeugen(r.householdId, 'besitzer', betreiber);
		expect(await einladungPruefen(e.token)).toMatchObject({ householdId: r.householdId, rolle: 'besitzer' });
	});
});
