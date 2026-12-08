/**
 * R2a Verbindungen (Entwurf 2026-12-07-haushalte-r2a, „Verbinden“) gegen bon_test, zurueckgerollt.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/verbindungen.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { households, householdMembers, users, receipts, receiptItems, zuordnungen, haushaltVerbindungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import type { Rolle } from '$lib/server/haushalt/mitglieder';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import { zaehlerLaden } from '$lib/server/bons/liste';
import {
	verbindungAnfragen,
	verbindungAnnehmen,
	verbindungAblehnen,
	verbindungEinstellen,
	verbindungTrennen,
	verbundeneHaushalte,
	verbindungenLaden
} from './verbindungen';

const AN = process.env.RUN_DB_TESTS === '1';

/** Zweiter Haushalt mit Stichwort und eigenem Mitglied der gewuenschten Rolle. */
async function andererHaushalt(tx: Tx, stichwort: string | null, rolle: Rolle = 'besitzer'): Promise<{ id: string; k: Zugriffskontext }> {
	const [h] = await tx
		.insert(households)
		.values({ name: 'Haushalt Beispiel', slug: `test-${randomUUID()}`, stichwort })
		.returning({ id: households.id });
	const [u] = await tx
		.insert(users)
		.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' })
		.returning({ id: users.id });
	await tx.insert(householdMembers).values({ householdId: h.id, userId: u.id, rolle, standard: true });
	return { id: h.id, k: { haushaltId: h.id, nutzerId: u.id, rolle } };
}

/** Kurzes Stichwort, das es in bon_test sicher nicht gibt. */
const wort = () => `t${randomUUID().slice(0, 8)}`;

async function verbunden(tx: Tx) {
	const a = await testHaushalt(tx);
	const sw = wort();
	const b = await andererHaushalt(tx, sw);
	expect(await verbindungAnfragen(a.k, sw, 'fragen', true, tx as never)).toBe('ok');
	const [v] = await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.vonHouseholdId, a.haushaltId));
	expect(await verbindungAnnehmen(b.k, v.id, 'direkt', false, tx as never)).toBe('ok');
	return { a, b, verbindungId: v.id };
}

describe.skipIf(!AN)('Verbindungen zwischen Haushalten', () => {
	it('Anfrage per Stichwort und Annahme ergibt eine Verbindung mit je eigenen Einstellungen', () =>
		zurueckgerollt(async (tx) => {
			const { a, b, verbindungId } = await verbunden(tx);
			const [v] = await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.id, verbindungId));
			expect(v).toMatchObject({ status: 'verbunden', vonEingang: 'fragen', vonPreiseTeilen: true, anEingang: 'direkt', anPreiseTeilen: false, angefragtVon: a.nutzerId });
			expect(v.verbundenAm).not.toBeNull();
			// Jede Seite sieht nur den Namen der anderen und ihre EIGENEN Einstellungen.
			expect(await verbindungenLaden(a.k, tx as never)).toEqual([
				{ id: verbindungId, anderer: { name: 'Haushalt Beispiel' }, status: 'verbunden', richtung: 'ausgehend', meinEingang: 'fragen', meinePreiseTeilen: true }
			]);
			const vonB = await verbindungenLaden(b.k, tx as never);
			expect(vonB).toMatchObject([{ id: verbindungId, anderer: { name: 'Testhaushalt' }, richtung: 'eingehend', meinEingang: 'direkt', meinePreiseTeilen: false }]);
			// Einstellen setzt nur die eigenen Spalten.
			expect(await verbindungEinstellen(b.k, verbindungId, 'fragen', true, tx as never)).toBe('ok');
			const [nachher] = await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.id, verbindungId));
			expect(nachher).toMatchObject({ vonEingang: 'fragen', vonPreiseTeilen: true, anEingang: 'fragen', anPreiseTeilen: true });
		}));

	it('unbekanntes Stichwort, eigenes Stichwort, schon verbunden/angefragt → unbekannt/eigener/schon', () =>
		zurueckgerollt(async (tx) => {
			const a = await testHaushalt(tx);
			const eigenes = wort();
			await tx.update(households).set({ stichwort: eigenes }).where(eq(households.id, a.haushaltId));
			const sw = wort();
			const b = await andererHaushalt(tx, sw);
			expect(await verbindungAnfragen(a.k, wort(), 'direkt', false, tx as never)).toBe('unbekannt');
			expect(await verbindungAnfragen(a.k, '', 'direkt', false, tx as never)).toBe('unbekannt');
			expect(await verbindungAnfragen(a.k, eigenes.toUpperCase(), 'direkt', false, tx as never)).toBe('eigener');
			expect(await verbindungAnfragen(a.k, ` ${sw} `, 'direkt', false, tx as never)).toBe('ok');
			expect(await verbindungAnfragen(a.k, sw, 'direkt', false, tx as never)).toBe('schon');
			// Die Gegenrichtung ist dieselbe Verbindung.
			expect(await verbindungAnfragen(b.k, eigenes, 'direkt', false, tx as never)).toBe('schon');
		}));

	it('Mitglied und Bon-Scanner → KeineBerechtigung', () =>
		zurueckgerollt(async (tx) => {
			for (const rolle of ['mitglied', 'bon_scanner'] as const) {
				const { k } = await testHaushalt(tx, { rolle });
				await expect(verbindungAnfragen(k, 'egal', 'direkt', false, tx as never)).rejects.toBeInstanceOf(KeineBerechtigung);
				await expect(verbindungenLaden(k, tx as never)).rejects.toBeInstanceOf(KeineBerechtigung);
				await expect(verbindungTrennen(k, randomUUID(), tx as never)).rejects.toBeInstanceOf(KeineBerechtigung);
			}
		}));

	it('nur die angefragte Seite nimmt an; ablehnen bzw. zurueckziehen loescht die Anfrage', () =>
		zurueckgerollt(async (tx) => {
			const a = await testHaushalt(tx);
			const sw = wort();
			const b = await andererHaushalt(tx, sw);
			await verbindungAnfragen(a.k, sw, 'direkt', false, tx as never);
			const [v] = await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.vonHouseholdId, a.haushaltId));
			expect(await verbindungAnnehmen(a.k, v.id, 'direkt', false, tx as never)).toBe('unbekannt');
			const fremd = await andererHaushalt(tx, null);
			expect(await verbindungAblehnen(fremd.k, v.id, tx as never)).toBe('unbekannt');
			expect(await verbindungAblehnen(a.k, v.id, tx as never)).toBe('ok');
			expect(await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.id, v.id))).toHaveLength(0);
			// Die Anfrage zaehlt beim angefragten Haushalt im Posteingang-Zaehler.
			await verbindungAnfragen(a.k, sw, 'direkt', false, tx as never);
			expect((await zaehlerLaden(tx as never, b.k)).anfragen).toBe(1);
			expect((await zaehlerLaden(tx as never, b.k)).posteingang).toBe(1);
			expect((await zaehlerLaden(tx as never, b.k)).brauchtDich).toBe(0);
			expect((await zaehlerLaden(tx as never, a.k)).anfragen).toBe(0);
		}));

	it('verbundeneHaushalte liefert nur verbundene, nicht angefragte — mit dem Eingang der ANDEREN Seite', () =>
		zurueckgerollt(async (tx) => {
			const { a, b } = await verbunden(tx);
			const sw = wort();
			await andererHaushalt(tx, sw);
			await verbindungAnfragen(a.k, sw, 'direkt', false, tx as never);
			expect(await verbundeneHaushalte(a.haushaltId, tx as never)).toEqual([{ householdId: b.id, name: 'Haushalt Beispiel', eingang: 'direkt' }]);
			expect(await verbundeneHaushalte(b.id, tx as never)).toEqual([{ householdId: a.haushaltId, name: 'Testhaushalt', eingang: 'fragen' }]);
		}));

	it('Trennen: offene Zuordnung → zurueckgenommen, Ziel-Bon weg, angenommene bleiben, Vormerkungen fallen weg', () =>
		zurueckgerollt(async (tx) => {
			const { a, b, verbindungId } = await verbunden(tx);
			const bon = async (householdId: string, uploadedBy: string, status: 'confirmed' | 'eingang', bild: boolean) => {
				const [r] = await tx
					.insert(receipts)
					.values({ householdId, uploadedBy, status, imagePath: bild ? 'test/x.webp' : null, thumbPath: bild ? 'test/x.thumb.webp' : null, totalGrossCents: 100 })
					.returning({ id: receipts.id });
				return r.id;
			};
			const quelle = await bon(a.haushaltId, a.nutzerId, 'confirmed', true);
			const zuordnung = async (status: 'offen' | 'angenommen', zielBon: string) => {
				const [z] = await tx
					.insert(zuordnungen)
					.values({ quelleReceiptId: quelle, vonHouseholdId: a.haushaltId, zielHouseholdId: b.id, zielReceiptId: zielBon, status, absenderUserId: a.nutzerId })
					.returning({ id: zuordnungen.id });
				await tx.update(receipts).set({ zuordnungId: z.id }).where(eq(receipts.id, zielBon));
				return z.id;
			};
			const offenerZiel = await bon(b.id, a.nutzerId, 'eingang', false);
			const angenommenerZiel = await bon(b.id, a.nutzerId, 'confirmed', false);
			const offen = await zuordnung('offen', offenerZiel);
			const angenommen = await zuordnung('angenommen', angenommenerZiel);
			await tx.insert(receiptItems).values([
				{ receiptId: quelle, lineNo: 1, rawText: 'A', totalPriceCents: 10, zuordnungId: offen },
				{ receiptId: quelle, lineNo: 2, rawText: 'B', totalPriceCents: 20, zuordnungId: angenommen },
				{ receiptId: quelle, lineNo: 3, rawText: 'C', totalPriceCents: 30, fuerHouseholdId: b.id }
			]);
			// Vormerkung in der Gegenrichtung (B merkt etwas fuer A vor).
			const bBon = await bon(b.id, b.k.nutzerId, 'confirmed', true);
			await tx.insert(receiptItems).values({ receiptId: bBon, lineNo: 1, rawText: 'D', totalPriceCents: 40, fuerHouseholdId: a.haushaltId });

			expect(await verbindungTrennen(b.k, verbindungId, tx as never)).toBe('ok');

			expect(await tx.select().from(haushaltVerbindungen).where(eq(haushaltVerbindungen.id, verbindungId))).toHaveLength(0);
			const status = Object.fromEntries((await tx.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, quelle))).map((z) => [z.id, z.status]));
			expect(status).toEqual({ [offen]: 'zurueckgenommen', [angenommen]: 'angenommen' });
			expect(await tx.select().from(receipts).where(eq(receipts.id, offenerZiel))).toHaveLength(0);
			expect(await tx.select().from(receipts).where(eq(receipts.id, angenommenerZiel))).toHaveLength(1);
			const vormerkungen = await tx.select({ fuer: receiptItems.fuerHouseholdId }).from(receiptItems).where(eq(receiptItems.receiptId, quelle));
			expect(vormerkungen.map((z) => z.fuer)).toEqual([null, null, null]);
			const gegen = await tx.select({ fuer: receiptItems.fuerHouseholdId }).from(receiptItems).where(eq(receiptItems.receiptId, bBon));
			expect(gegen).toEqual([{ fuer: null }]);
			// Fremde Verbindung trennen → unbekannt.
			expect(await verbindungTrennen(a.k, verbindungId, tx as never)).toBe('unbekannt');
		}));
});
