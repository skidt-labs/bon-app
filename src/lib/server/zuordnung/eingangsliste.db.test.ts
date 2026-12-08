/**
 * R2a: der Eingang im Posteingang des Ziels (Entwurf 2026-12-07-haushalte-r2a, „Eingang“) gegen
 * bon_test, zurueckgerollt. Ziel-Bons werden direkt angelegt — wie sie entstehen, pruefen
 * senden.db.test.ts und eingang.db.test.ts.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/eingangsliste.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { households, householdMembers, receipts, receiptItems, users, zuordnungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { listeLaden, zaehlerLaden } from '$lib/server/bons/liste';
import { eingangAnnehmen } from './eingang';
import { eingangLaden, herkunftLaden, zuordnungenJeId } from './eingangsliste';

const RUN = process.env.RUN_DB_TESTS === '1';
type Rolle = Zugriffskontext['rolle'];

/**
 * Absender „Haushalt Beispiel“ (Erika), Ziel mit Besitzer, Mitglied und — als Bon-Scanner —
 * Erika selbst: sie ist Hochladerin der Ziel-Bons und darf sie trotzdem nicht sehen.
 */
async function aufbau(tx: Tx) {
	const a = await testHaushalt(tx);
	await tx.update(households).set({ name: 'Haushalt Beispiel' }).where(eq(households.id, a.haushaltId));
	await tx.update(users).set({ displayName: 'Erika' }).where(eq(users.id, a.nutzerId));
	const b = await testHaushalt(tx);
	const person = async (rolle: Rolle, nutzerId?: string): Promise<Zugriffskontext> => {
		const id =
			nutzerId ??
			(
				await tx
					.insert(users)
					.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Testperson' })
					.returning({ id: users.id })
			)[0].id;
		await tx.insert(householdMembers).values({ householdId: b.haushaltId, userId: id, rolle, standard: false });
		return { haushaltId: b.haushaltId, nutzerId: id, rolle };
	};
	const mitglied = await person('mitglied');
	const verwalter = await person('verwalter');
	const scanner = await person('bon_scanner', a.nutzerId);

	/** Ein Ziel-Bon aus Milch 229, Brot 119, Rabatt -20 (2 Positionen, 3,28 €). */
	async function zielBon(o: { bon: 'eingang' | 'confirmed'; z: 'offen' | 'angenommen' | 'abgelehnt'; gesehen?: boolean }) {
		const [z] = await tx
			.insert(zuordnungen)
			.values({ vonHouseholdId: a.haushaltId, zielHouseholdId: b.haushaltId, status: o.z, absenderUserId: a.nutzerId, gesehenAm: o.gesehen ? new Date() : null })
			.returning({ id: zuordnungen.id });
		const [bon] = await tx
			.insert(receipts)
			.values({
				householdId: b.haushaltId,
				uploadedBy: a.nutzerId,
				merchantNameRaw: 'Musterladen',
				purchasedAt: new Date('2026-12-05T10:00:00Z'),
				totalGrossCents: 328,
				status: o.bon,
				sichtbarkeit: 'geteilt',
				imagePath: null,
				thumbPath: null,
				zuordnungId: z.id
			})
			.returning({ id: receipts.id });
		await tx.insert(receiptItems).values([
			{ receiptId: bon.id, lineNo: 1, rawText: 'Milch', totalPriceCents: 229 },
			{ receiptId: bon.id, lineNo: 2, rawText: 'Brot', totalPriceCents: 119 },
			{ receiptId: bon.id, lineNo: 3, rawText: 'Rabatt', lineType: 'discount', totalPriceCents: -20, appliesToLine: 2 }
		]);
		await tx.update(zuordnungen).set({ zielReceiptId: bon.id }).where(eq(zuordnungen.id, z.id));
		return { zuordnungId: z.id, bonId: bon.id };
	}
	return { a, b, mitglied, verwalter, scanner, zielBon };
}

describe.skipIf(!RUN)('Eingang im Posteingang (R2a)', () => {
	it('eingangLaden zeigt offene und ungesehene, nicht gesehene angenommene', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const offen = await t.zielBon({ bon: 'eingang', z: 'offen' });
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			await t.zielBon({ bon: 'confirmed', z: 'angenommen', gesehen: true });

			const liste = await eingangLaden(tx as never, t.mitglied);
			expect(liste.map((e) => e.zielReceiptId).sort()).toEqual([offen.bonId, neu.bonId].sort());
			const e = liste.find((x) => x.zielReceiptId === offen.bonId)!;
			expect(e).toEqual({
				zuordnungId: offen.zuordnungId,
				zielReceiptId: offen.bonId,
				vonHaushalt: 'Haushalt Beispiel',
				vonPerson: 'Erika',
				geschaeft: 'Musterladen',
				datum: new Date('2026-12-05T10:00:00Z'),
				positionen: 2,
				cents: 328,
				offen: true
			});
			expect(liste.find((x) => x.zielReceiptId === neu.bonId)!.offen).toBe(false);
			// Der Absender sieht im eigenen Haushalt keinen Eingang.
			expect(await eingangLaden(tx as never, t.a.k)).toEqual([]);
		}));

	it('Scanner bekommt [] — auch wenn er selbst abgeschickt hat', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const offen = await t.zielBon({ bon: 'eingang', z: 'offen' });
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			expect(await eingangLaden(tx as never, t.scanner)).toEqual([]);
			// Anti-Ziel „Ein Bon-Scanner sieht Eingänge“: auch die Liste und der Zaehler nicht.
			const { bons, zaehler } = await listeLaden(tx as never, t.scanner, { status: 'alle', monat: null, haendler: null, suche: null });
			expect(bons.map((b) => b.id)).not.toContain(offen.bonId);
			expect(bons.map((b) => b.id)).not.toContain(neu.bonId);
			expect(zaehler.eingang).toBe(0);
		}));

	it('nach dem Annehmen ist der Eingang weg (angenommen heisst gesehen)', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const offen = await t.zielBon({ bon: 'eingang', z: 'offen' });
			expect(await eingangAnnehmen(t.verwalter, offen.zuordnungId, tx as never)).toBe('ok');
			expect(await eingangLaden(tx as never, t.mitglied)).toEqual([]);
		}));

	it('zaehlerLaden: alle sehen eingang am Posteingang, brauchtDich bleibt bei der Liste', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			await t.zielBon({ bon: 'eingang', z: 'offen' });
			await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			await t.zielBon({ bon: 'confirmed', z: 'angenommen', gesehen: true });
			expect(await zaehlerLaden(tx as never, t.mitglied)).toMatchObject({ brauchtDich: 0, eingang: 2, posteingang: 2 });
			expect(await zaehlerLaden(tx as never, t.verwalter)).toMatchObject({ brauchtDich: 0, eingang: 2, posteingang: 2 });
		}));

	it('Listenzeile eines Ziel-Bons: von Haushalt und Person, kein Bild', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			const { bons } = await listeLaden(tx as never, t.mitglied, { status: 'alle', monat: null, haendler: null, suche: null });
			const zeile = bons.find((b) => b.id === neu.bonId)!;
			expect(zeile.von).toEqual({ haushalt: 'Haushalt Beispiel', person: 'Erika' });
			expect(zeile.bildVersion).toBeNull();
		}));

	// Verwerfen hiesse beim gebundenen Ziel-Bon Ablehnen — das geht mit Rueckfrage ueber die
	// Eingangskarte und die Ziel-Bon-Ansicht, nicht ueber das Listenmenue. Eigenstaendig: wie jeder Bon.
	it('Listenzeile: ein gebundener Ziel-Bon hat kein Verwerfen, ein eigenständiger schon', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			// Gebunden heisst: der Absender-Bon steht noch.
			const [quelle] = await tx
				.insert(receipts)
				.values({ householdId: t.a.haushaltId, uploadedBy: t.a.nutzerId, imagePath: 'test/q.webp', thumbPath: 'test/q.thumb.webp', status: 'confirmed', sichtbarkeit: 'geteilt' })
				.returning({ id: receipts.id });
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			await tx.update(zuordnungen).set({ quelleReceiptId: quelle.id }).where(eq(zuordnungen.id, neu.zuordnungId));
			const zeile = async (k: Zugriffskontext) =>
				(await listeLaden(tx as never, k, { status: 'alle', monat: null, haendler: null, suche: null })).bons.find((b) => b.id === neu.bonId)!;
			expect((await zeile(t.mitglied)).darfVerwerfen).toBe(false);
			expect((await zeile(t.verwalter)).darfVerwerfen).toBe(false);
			await tx.update(zuordnungen).set({ eigenstaendigAm: new Date() }).where(eq(zuordnungen.id, neu.zuordnungId));
			expect((await zeile(t.verwalter)).darfVerwerfen).toBe(true);
		}));

	it('herkunftLaden: Haushalt und Person der Zuordnung, sonst null', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			expect(await herkunftLaden(tx as never, neu.zuordnungId)).toEqual({ haushalt: 'Haushalt Beispiel', person: 'Erika' });
			expect(await herkunftLaden(tx as never, null)).toBeNull();
		}));

	// Fuer die Pruefansicht des Absenders: je Zuordnung Ziel, Status, angefasst (Task 8).
	it('zuordnungenJeId: Ziel, Name, Status und angefasst', () =>
		zurueckgerollt(async (tx) => {
			const t = await aufbau(tx);
			const neu = await t.zielBon({ bon: 'confirmed', z: 'angenommen' });
			await tx.update(households).set({ name: 'Haushalt Musterhaus' }).where(eq(households.id, t.b.haushaltId));
			await tx.update(zuordnungen).set({ angefasstAm: new Date() }).where(eq(zuordnungen.id, neu.zuordnungId));
			const m = await zuordnungenJeId(tx as never, t.a.k, [neu.zuordnungId, neu.zuordnungId]);
			expect(m.get(neu.zuordnungId)).toEqual({
				zuordnungId: neu.zuordnungId,
				zielId: t.b.haushaltId,
				haushalt: 'Haushalt Musterhaus',
				status: 'angenommen',
				angefasst: true
			});
			// Nur Zuordnungen, die dieser Haushalt geschickt hat.
			expect((await zuordnungenJeId(tx as never, t.mitglied, [neu.zuordnungId])).size).toBe(0);
			expect((await zuordnungenJeId(tx as never, t.a.k, [])).size).toBe(0);
		}));
});
