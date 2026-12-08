/**
 * R2a: abgeschickte Positionen gegen Neuschreiben und Loeschen (Entwurf 2026-12-07-haushalte-r2a,
 * „Alle Wege, die Positionen neu schreiben“, „Löschen des Absender-Bons“) gegen bon_test,
 * zurueckgerollt. Bilder sind Attrappen — kein Test fasst ./data/receipts an.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/sperren.db.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';

const loescheBilder = vi.hoisted(() => vi.fn(async (_p: string[]) => {}));
vi.mock('$lib/server/storage/images', async (original) => ({
	...(await original<typeof import('$lib/server/storage/images')>()),
	loescheBilder
}));

import { db } from '$lib/server/db';
import { categories, households, receipts, receiptItems, zuordnungen, haushaltVerbindungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { korrekturenSchema, korrekturenAnwenden, KorrekturVerfehlt } from '$lib/server/receipts/korrekturen';
import { bonReaktivieren } from '$lib/server/bons/liste';
import { bildErsetzen, bildUebernehmen } from '$lib/server/bons/bild';
import { inPapierkorbLegen, ausPapierkorbHolen, endgueltigLoeschen } from '$lib/server/bons/papierkorb';
import { beiUnsCents } from './zaehlen';
import { hatAbgeschickte, ABGESCHICKT } from './sperren';

const RUN = process.env.RUN_DB_TESTS === '1';
type V = typeof db;
type Modus = 'direkt' | 'fragen';

/** Verbundener Haushalt, in den A schicken darf. */
async function ziel(tx: Tx, a: { haushaltId: string }, modus: Modus, name: string) {
	const [h] = await tx.insert(households).values({ name, slug: `test-${randomUUID()}` }).returning({ id: households.id });
	await tx.insert(haushaltVerbindungen).values({ vonHouseholdId: a.haushaltId, anHouseholdId: h.id, status: 'verbunden', anEingang: modus, verbundenAm: new Date() });
	return h.id;
}

/** A mit bestaetigtem Bon (Milch 229, Brot 119, Rabatt -20 auf Brot, Kaese 672 = 1000). */
async function aufbau(tx: Tx) {
	const a = await testHaushalt(tx);
	const [bon] = await tx
		.insert(receipts)
		.values({
			householdId: a.haushaltId,
			uploadedBy: a.nutzerId,
			imagePath: `test/sperren-${randomUUID()}.webp`,
			thumbPath: `test/sperren-${randomUUID()}.thumb.webp`,
			status: 'review',
			sichtbarkeit: 'geteilt',
			merchantNameRaw: 'Musterladen',
			purchasedAt: new Date('2026-12-05T10:00:00Z'),
			totalGrossCents: 1000
		})
		.returning({ id: receipts.id });
	await tx.insert(receiptItems).values([
		{ receiptId: bon.id, lineNo: 1, rawText: 'Milch', totalPriceCents: 229 },
		{ receiptId: bon.id, lineNo: 2, rawText: 'Brot', totalPriceCents: 119 },
		{ receiptId: bon.id, lineNo: 3, rawText: 'Rabatt', lineType: 'discount', totalPriceCents: -20, appliesToLine: 2 },
		{ receiptId: bon.id, lineNo: 4, rawText: 'Kaese', totalPriceCents: 672 }
	]);
	return { a, bonId: bon.id };
}

type Rumpf = ReturnType<typeof korrekturenSchema.parse>;

async function rumpf(tx: Tx, bonId: string, fuer: Record<number, string | null> = {}): Promise<Rumpf> {
	const [kopf] = await tx.select().from(receipts).where(eq(receipts.id, bonId));
	const zeilen = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
	return korrekturenSchema.parse({
		receipt: {
			merchantNameRaw: kopf.merchantNameRaw,
			purchasedAt: kopf.purchasedAt?.toISOString() ?? null,
			totalGrossCents: kopf.totalGrossCents,
			paymentMethod: kopf.paymentMethod,
			privatBehalten: false
		},
		items: zeilen.map((z) => ({
			id: z.id,
			lineNo: z.lineNo,
			rawText: z.rawText,
			lineType: z.lineType,
			quantity: z.quantity,
			unit: z.unit,
			unitPriceCents: z.unitPriceCents,
			totalPriceCents: z.totalPriceCents,
			vatClass: z.vatClass,
			appliesToLine: z.appliesToLine,
			categoryId: z.categoryId,
			fuer: z.lineNo in fuer ? fuer[z.lineNo] : z.fuerHouseholdId
		})),
		geloescht: []
	});
}

async function speichern(tx: Tx, k: Zugriffskontext, bonId: string, r: Rumpf, bestaetigen = false) {
	const [kopf] = await tx.select({ status: receipts.status }).from(receipts).where(eq(receipts.id, bonId));
	return korrekturenAnwenden(tx, bonId, r, { bestaetigen, userId: k.nutzerId, ausStatus: kopf.status, k });
}

/** Zeilen vormerken und (bestaetigen = true) abschicken. */
async function vormerken(tx: Tx, k: Zugriffskontext, bonId: string, fuer: Record<number, string>, bestaetigen: boolean) {
	await speichern(tx, k, bonId, await rumpf(tx, bonId, fuer), bestaetigen);
}

const status = async (tx: Tx, id: string) => (await tx.select({ s: receipts.status }).from(receipts).where(eq(receipts.id, id)))[0]?.s;
const vormerkungen = async (tx: Tx, bonId: string) =>
	(await tx.select({ f: receiptItems.fuerHouseholdId }).from(receiptItems).where(eq(receiptItems.receiptId, bonId))).filter((z) => z.f !== null).length;
const fang = (tx: Tx, f: (innen: Tx) => Promise<unknown>) => tx.transaction((innen) => f(innen as Tx)).catch((e: unknown) => e);
const BILD_DEPS = {
	speichern: vi.fn(async () => ({ imagePath: 'test/neu.webp', thumbPath: 'test/neu.thumb.webp', width: 800 })),
	loeschen: vi.fn(async () => {}),
	einreihen: vi.fn(async () => {})
};

describe.skipIf(!RUN)('Abgeschickte Positionen: Neuschreiben', () => {
	it('hatAbgeschickte: nur offen/angenommen zählt, Vormerkung nicht', () =>
		zurueckgerollt(async (tx) => {
			const { a, bonId } = await aufbau(tx);
			const b = await ziel(tx, a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, a.k, bonId, { 1: b }, false);
			expect(await hatAbgeschickte(tx as unknown as V, bonId)).toBe(false);
			await vormerken(tx, a.k, bonId, {}, true);
			expect(await hatAbgeschickte(tx as unknown as V, bonId)).toBe(true);
		}));

	it('Wiederholen (fehlgeschlagen) mit abgeschickter Zeile → nichts; mit nur Vormerkung → ok, Zahl der wegfallenden Vormerkungen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 1: b }, true);
			await tx.update(receipts).set({ status: 'failed' }).where(eq(receipts.id, s.bonId));
			expect(await bonReaktivieren(tx as unknown as V, s.a.k, s.bonId)).toBeNull();
			expect(await status(tx, s.bonId)).toBe('failed');

			const t = await aufbau(tx);
			const bt = await ziel(tx, t.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, t.a.k, t.bonId, { 1: bt, 4: bt }, false);
			await tx.update(receipts).set({ status: 'failed' }).where(eq(receipts.id, t.bonId));
			expect(await bonReaktivieren(tx as unknown as V, t.a.k, t.bonId)).toEqual({ id: t.bonId, vormerkungenWeg: 2 });
			expect(await status(tx, t.bonId)).toBe('pending');
			// Weg sind sie, sobald der Worker die Positionen neu schreibt (er loescht alle Zeilen).
		}));

	it('Neu auslesen (Bild bearbeiten) mit abgeschickter Zeile → 409; mit nur Vormerkung → ok, Zahl der wegfallenden Vormerkungen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 1: b }, true);
			await tx.update(receipts).set({ status: 'review' }).where(eq(receipts.id, s.bonId));
			expect(await bildErsetzen(tx as unknown as V, s.a.k, s.bonId, Buffer.from('x'), BILD_DEPS)).toEqual({ ok: false, status: 409, meldung: ABGESCHICKT });
			expect(await status(tx, s.bonId)).toBe('review');

			const t = await aufbau(tx);
			const bt = await ziel(tx, t.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, t.a.k, t.bonId, { 1: bt }, false);
			expect(await bildErsetzen(tx as unknown as V, t.a.k, t.bonId, Buffer.from('x'), BILD_DEPS)).toEqual({ ok: true, vormerkungenWeg: 1 });
			expect(await status(tx, t.bonId)).toBe('pending');
		}));

	it('Bild übernehmen: Quelle mit abgeschickter Zeile → 409, nichts verworfen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 1: b }, true);
			const [z] = await tx
				.insert(receipts)
				.values({ householdId: s.a.haushaltId, uploadedBy: s.a.nutzerId, imagePath: 'test/z.webp', thumbPath: 'test/z.thumb.webp', status: 'confirmed', sichtbarkeit: 'geteilt' })
				.returning({ id: receipts.id });
			const deps = { lesen: vi.fn(async () => Buffer.from('b')), speichern: BILD_DEPS.speichern, loeschen: vi.fn(async () => {}) };
			expect(await bildUebernehmen(tx as unknown as V, s.a.k, z.id, s.bonId, deps)).toEqual({ ok: false, status: 409, meldung: ABGESCHICKT });
			expect(await status(tx, s.bonId)).toBe('confirmed');
			expect(deps.lesen).not.toHaveBeenCalled();
		}));

	it('Review Focus 2: PUT ändert Preis/Text/Menge/Art/Bezug oder löscht eine abgeschickte Zeile → 409, nichts geändert; Kategorie und neue Zeile davor gehen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 2: b }, true);
			// Zeile 2 (Brot) und ihr Rabatt (Zeile 3) sind abgeschickt.
			const varianten: ((r: Rumpf) => Rumpf)[] = [
				(r) => ({ ...r, items: r.items.map((i) => (i.lineNo === 2 ? { ...i, totalPriceCents: 1 } : i)) }),
				(r) => ({ ...r, items: r.items.map((i) => (i.lineNo === 2 ? { ...i, rawText: 'Anders' } : i)) }),
				(r) => ({ ...r, items: r.items.map((i) => (i.lineNo === 2 ? { ...i, quantity: '3' } : i)) }),
				(r) => ({ ...r, items: r.items.map((i) => (i.lineNo === 3 ? { ...i, lineType: 'deposit' as const, totalPriceCents: 20 } : i)) }),
				(r) => ({ ...r, items: r.items.map((i) => (i.lineNo === 3 ? { ...i, appliesToLine: 1 } : i)) }),
				(r) => ({
					...r,
					items: r.items.filter((i) => i.lineNo !== 3).map((i) => (i.lineNo === 4 ? { ...i, lineNo: 3 } : i)),
					geloescht: [r.items.find((i) => i.lineNo === 3)!.id!]
				})
			];
			for (const v of varianten) {
				const f = await fang(tx, async (innen) => speichern(innen, s.a.k, s.bonId, v(await rumpf(innen, s.bonId))));
				expect(f).toBeInstanceOf(KorrekturVerfehlt);
				expect(f).toMatchObject({ art: 'abgeschickt' });
			}
			const [brot] = await tx.select().from(receiptItems).where(and(eq(receiptItems.receiptId, s.bonId), eq(receiptItems.lineNo, 2)));
			expect(brot).toMatchObject({ rawText: 'Brot', totalPriceCents: 119 });

			// Erlaubt: Kategorie an der abgeschickten Zeile, eine neue Zeile ganz vorne (alles rueckt nach).
			const [kat] = await tx.select({ id: categories.id }).from(categories).limit(1);
			const r = await rumpf(tx, s.bonId);
			r.items = [
				{ ...r.items[0], id: null, lineNo: 1, rawText: 'Tuete', totalPriceCents: 10, appliesToLine: null, categoryId: null, fuer: null },
				...r.items.map((i) => ({ ...i, lineNo: i.lineNo + 1, appliesToLine: i.appliesToLine === null ? null : i.appliesToLine + 1, categoryId: i.lineNo === 2 ? kat.id : i.categoryId }))
			];
			await speichern(tx, s.a.k, s.bonId, r);
			const [rabatt] = await tx.select().from(receiptItems).where(and(eq(receiptItems.receiptId, s.bonId), eq(receiptItems.rawText, 'Rabatt')));
			expect(rabatt.appliesToLine).toBe(3);
		}));

	it('„Meine Fassung speichern“ (ueberschreiben) mit abgeschickter Zeile → 409; mit nur Vormerkung → Vormerkungen fallen weg', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 1: b }, true);
			const r = { ...(await rumpf(tx, s.bonId)), ueberschreiben: true };
			const f = await fang(tx, (innen) => speichern(innen, s.a.k, s.bonId, r));
			expect(f).toMatchObject({ art: 'abgeschickt' });

			const t = await aufbau(tx);
			const bt = await ziel(tx, t.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, t.a.k, t.bonId, { 1: bt }, false);
			let gemeldet: unknown = null;
			const [kopf] = await tx.select({ status: receipts.status }).from(receipts).where(eq(receipts.id, t.bonId));
			await korrekturenAnwenden(tx, t.bonId, { ...(await rumpf(tx, t.bonId)), ueberschreiben: true }, {
				bestaetigen: false,
				userId: t.a.nutzerId,
				ausStatus: kopf.status,
				k: t.a.k,
				beimUeberschreiben: (z) => (gemeldet = z)
			});
			expect(gemeldet).toMatchObject({ vormerkungen: 1 });
			expect(await vormerkungen(tx, t.bonId)).toBe(0);
		}));
});

describe.skipIf(!RUN)('Abgeschickte Positionen: Löschen des Absender-Bons', () => {
	it('Papierkorb: offener Ziel-Bon weg, angenommener bleibt und ist eigenständig; nach Wiederherstellen weiter eigenständig, Prüfregel hält', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const offen = await ziel(tx, s.a, 'fragen', 'Haushalt Beispiel');
			const direkt = await ziel(tx, s.a, 'direkt', 'Haushalt Musterhaus');
			await vormerken(tx, s.a.k, s.bonId, { 1: offen, 4: direkt }, true);
			const zz = await tx.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, s.bonId));
			const zOffen = zz.find((z) => z.zielHouseholdId === offen)!;
			const zDirekt = zz.find((z) => z.zielHouseholdId === direkt)!;

			expect(await inPapierkorbLegen(tx as unknown as V, s.a.k, s.bonId, true)).toEqual({ ok: true });
			const nachher = await tx.select().from(zuordnungen).where(inArray(zuordnungen.id, [zOffen.id, zDirekt.id]));
			const o = nachher.find((z) => z.id === zOffen.id)!;
			const d = nachher.find((z) => z.id === zDirekt.id)!;
			expect(o.status).toBe('zurueckgenommen');
			expect(await status(tx, zOffen.zielReceiptId!)).toBeUndefined();
			expect(d.status).toBe('angenommen');
			expect(d.eigenstaendigAm).not.toBeNull();
			expect(await status(tx, zDirekt.zielReceiptId!)).toBe('confirmed');

			expect(await ausPapierkorbHolen(tx as unknown as V, s.a.k, s.bonId, async () => {})).toMatchObject({ ok: true, status: 'confirmed' });
			const [wieder] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, zDirekt.id));
			expect(wieder.eigenstaendigAm).not.toBeNull();
			// Pruefregel: Kaese (672) zaehlt beim Ziel, der Rest beim Absender.
			const [q] = await tx.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, s.bonId));
			const [zb] = await tx.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, zDirekt.zielReceiptId!));
			expect(q.c).toBe(328);
			expect((q.c ?? 0) + (zb.c ?? 0)).toBe(1000);
			// Abgegebene Zeilen bleiben gesperrt — ein Neuschreiben machte sie beim Absender wieder zaehlbar.
			expect(await hatAbgeschickte(tx as unknown as V, s.bonId)).toBe(true);
		}));

	it('Endgültig löschen: angenommener Ziel-Bon bleibt, Verknüpfung weg', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const direkt = await ziel(tx, s.a, 'direkt', 'Haushalt Beispiel');
			await vormerken(tx, s.a.k, s.bonId, { 4: direkt }, true);
			const [z] = await tx.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, s.bonId));
			await inPapierkorbLegen(tx as unknown as V, s.a.k, s.bonId, true);
			expect(await endgueltigLoeschen(tx as unknown as V, s.a.k, s.bonId)).toEqual({ ok: true });
			const [danach] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, z.id));
			expect(danach.quelleReceiptId).toBeNull();
			expect(await status(tx, z.zielReceiptId!)).toBe('confirmed');
		}));

	it('Ziel-Bon in den Papierkorb durch den Ziel-Besitzer = Ablehnen; durch ein Mitglied → 403', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const b = await testHaushalt(tx);
			await tx.insert(haushaltVerbindungen).values({ vonHouseholdId: s.a.haushaltId, anHouseholdId: b.haushaltId, status: 'verbunden', anEingang: 'direkt', verbundenAm: new Date() });
			await vormerken(tx, s.a.k, s.bonId, { 1: b.haushaltId }, true);
			const [z] = await tx.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, s.bonId));
			const mitglied: Zugriffskontext = { ...b.k, rolle: 'mitglied' };
			expect(await inPapierkorbLegen(tx as unknown as V, mitglied, z.zielReceiptId!, true)).toMatchObject({ ok: false, status: 403 });
			// Bestaetigt: erst die Rueckfrage, dann ablehnen.
			expect(await inPapierkorbLegen(tx as unknown as V, b.k, z.zielReceiptId!, false)).toMatchObject({ ok: false, status: 409, brauchtRueckfrage: true });
			expect(await inPapierkorbLegen(tx as unknown as V, b.k, z.zielReceiptId!, true)).toEqual({ ok: true });
			expect(await status(tx, z.zielReceiptId!)).toBeUndefined();
			const [danach] = await tx.select().from(zuordnungen).where(eq(zuordnungen.id, z.id));
			expect(danach.status).toBe('abgelehnt');
			const [q] = await tx.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, s.bonId));
			expect(q.c).toBe(1000);
		}));
});
