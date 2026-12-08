import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { receipts, users, householdMembers, zuordnungen } from '$lib/server/db/schema';
import { testHaushalt, zurueckgerollt, type Tx } from '$lib/server/db/testdaten';
import { DOPPEL_GRUND } from '$lib/bons/beanstandungen';
import { sofortLoeschen } from './sofortLoeschen';

/**
 * „Neu fotografieren“ (0.14.0) gegen die Test-Datenbank, zurueckgerollt:
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/bons/sofortLoeschen.db.test.ts
 *
 * Nur Schein-Bildpfade: das Loeschen der (nicht vorhandenen) Dateien ist harmlos.
 */
const AUS = process.env.RUN_DB_TESTS !== '1';
const MIN = 60_000;

async function bon(tx: Tx, haushaltId: string, nutzerId: string, werte: Partial<typeof receipts.$inferInsert> = {}) {
	const [b] = await tx
		.insert(receipts)
		.values({
			householdId: haushaltId,
			uploadedBy: nutzerId,
			imagePath: `test/sofort-${randomUUID()}.webp`,
			thumbPath: `test/sofort-${randomUUID()}.thumb.webp`,
			status: 'pending',
			...werte
		})
		.returning({ id: receipts.id, createdAt: receipts.createdAt });
	return b;
}
const da = async (tx: Tx, id: string) => (await tx.select({ id: receipts.id }).from(receipts).where(eq(receipts.id, id))).length === 1;

describe.skipIf(AUS)('sofortLoeschen', () => {
	it('loescht den eigenen, gerade hochgeladenen Bon endgueltig — auch waehrend er gelesen wird', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			for (const status of ['pending', 'extracting', 'review', 'failed'] as const) {
				const b = await bon(tx, k.haushaltId, k.nutzerId, { status });
				expect(await sofortLoeschen(tx as never, k, b.id, new Date(b.createdAt.getTime() + MIN))).toEqual({ ok: true });
				expect(await da(tx, b.id)).toBe(false);
			}
		});
	});

	it('loest den Doppel-Hinweis eines Bons, der auf ihn zeigte', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			const b = await bon(tx, k.haushaltId, k.nutzerId, { status: 'review' });
			const zeigt = await bon(tx, k.haushaltId, k.nutzerId, { status: 'review', vermutetesOriginalId: b.id, needsReviewReason: [DOPPEL_GRUND] });
			await sofortLoeschen(tx as never, k, b.id, new Date(b.createdAt.getTime() + MIN));
			const [z] = await tx.select().from(receipts).where(eq(receipts.id, zeigt.id));
			expect(z.vermutetesOriginalId).toBeNull();
		});
	});

	it('fremder Bon: 403, bleibt', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			const [u] = await tx.insert(users).values({ oidcSub: `t-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Zweite' }).returning({ id: users.id });
			await tx.insert(householdMembers).values({ householdId: k.haushaltId, userId: u.id, rolle: 'mitglied' });
			const b = await bon(tx, k.haushaltId, u.id, { sichtbarkeit: 'geteilt' });
			const r = await sofortLoeschen(tx as never, k, b.id, new Date(b.createdAt.getTime() + MIN));
			expect(r).toMatchObject({ ok: false, status: 403 });
			expect(await da(tx, b.id)).toBe(true);
		});
	});

	// Abschlusspruefung R2a, I1: die absendende Person ist Hochladerin des Ziel-Bons und kann
	// im Ziel Mitglied sein. Weg waere er, zaehlten die Positionen in keinem Haushalt.
	it('R2a: offener Ziel-Bon, den man selbst geschickt hat: 409, bleibt', async () => {
		await zurueckgerollt(async (tx) => {
			const ziel = await testHaushalt(tx);
			const von = await testHaushalt(tx);
			const [z] = await tx
				.insert(zuordnungen)
				.values({ vonHouseholdId: von.haushaltId, zielHouseholdId: ziel.haushaltId, status: 'offen', absenderUserId: ziel.nutzerId })
				.returning({ id: zuordnungen.id });
			const b = await bon(tx, ziel.haushaltId, ziel.nutzerId, { status: 'eingang', imagePath: null, thumbPath: null, sichtbarkeit: 'geteilt', zuordnungId: z.id });
			const r = await sofortLoeschen(tx as never, ziel.k, b.id, new Date(b.createdAt.getTime() + MIN));
			expect(r).toMatchObject({ ok: false, status: 409 });
			expect(await da(tx, b.id)).toBe(true);
		});
	});

	it('aelter als 10 Minuten: 409, bleibt', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			const b = await bon(tx, k.haushaltId, k.nutzerId);
			const r = await sofortLoeschen(tx as never, k, b.id, new Date(b.createdAt.getTime() + 11 * MIN));
			expect(r).toMatchObject({ ok: false, status: 409 });
			expect(await da(tx, b.id)).toBe(true);
		});
	});

	it('bestaetigt oder im Papierkorb: 409, bleibt', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			for (const werte of [{ status: 'confirmed' as const, confirmedAt: new Date() }, { status: 'verworfen' as const, verworfenAm: new Date(), statusVorVerwerfen: 'review' as const }]) {
				const b = await bon(tx, k.haushaltId, k.nutzerId, werte);
				const r = await sofortLoeschen(tx as never, k, b.id, new Date(b.createdAt.getTime() + MIN));
				expect(r).toMatchObject({ ok: false, status: 409 });
				expect(await da(tx, b.id)).toBe(true);
			}
		});
	});

	it('unbekannt: 404', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			expect(await sofortLoeschen(tx as never, k, randomUUID())).toMatchObject({ ok: false, status: 404 });
		});
	});
});
