/**
 * R2a Eingang beim Ziel (Entwurf 2026-12-07-haushalte-r2a, „Eingang“, „Zurücknehmen“) gegen
 * bon_test. Die meisten Faelle zurueckgerollt; der Wettlauf und die Routen brauchen echte,
 * festgeschriebene Zeilen (eigene Verbindungen) — die raeumt `afterAll` gezielt weg.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/zuordnung/eingang.db.test.ts
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { categories, households, householdMembers, receipts, receiptItems, users, zuordnungen, haushaltVerbindungen } from '$lib/server/db/schema';
import { zurueckgerollt, testHaushalt, type Tx } from '$lib/server/db/testdaten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import { bonLaden } from '$lib/server/bons/liste';
import { inPapierkorbLegen } from '$lib/server/bons/papierkorb';
import { korrekturenSchema, korrekturenAnwenden, KorrekturVerfehlt } from '$lib/server/receipts/korrekturen';
import { beiUnsCents } from './zaehlen';
import { verbindungTrennen } from './verbindungen';
import { eingangAnnehmen, eingangAblehnen, zuordnungZuruecknehmen, zielBonGesehen } from './eingang';

const RUN = process.env.RUN_DB_TESTS === '1';
type Modus = 'direkt' | 'fragen';
type V = typeof db;

/**
 * Absender A (Besitzer) mit Bon (Milch 229, Brot 119, Rabatt -20 auf Brot, Kaese 672, Summe
 * 1000), Ziel B mit Besitzer und Mitglied, verbunden. `senden` schickt die Zeilen gleich ab.
 */
async function aufbau(d: Tx, opts: { modus?: Modus; senden?: number[]; merke?: (haushalte: string[], nutzer: string[]) => void } = {}) {
	const a = await testHaushalt(d);
	const b = await testHaushalt(d);
	await d.update(households).set({ name: 'Haushalt Beispiel' }).where(eq(households.id, b.haushaltId));
	const [mitgliedNutzer] = await d
		.insert(users)
		.values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' })
		.returning({ id: users.id });
	await d.insert(householdMembers).values({ householdId: b.haushaltId, userId: mitgliedNutzer.id, rolle: 'mitglied', standard: true });
	const mitglied: Zugriffskontext = { haushaltId: b.haushaltId, nutzerId: mitgliedNutzer.id, rolle: 'mitglied' };
	// Festgeschrieben: sofort merken, damit afterAll auch nach einem Absturz weiter unten aufraeumt.
	opts.merke?.([a.haushaltId, b.haushaltId], [a.nutzerId, b.nutzerId, mitgliedNutzer.id]);
	const [verbindung] = await d
		.insert(haushaltVerbindungen)
		.values({ vonHouseholdId: a.haushaltId, anHouseholdId: b.haushaltId, status: 'verbunden', anEingang: opts.modus ?? 'direkt', verbundenAm: new Date() })
		.returning({ id: haushaltVerbindungen.id });
	const [bon] = await d
		.insert(receipts)
		.values({
			householdId: a.haushaltId,
			uploadedBy: a.nutzerId,
			imagePath: 'test/eingang.webp',
			thumbPath: 'test/eingang.thumb.webp',
			status: 'review',
			sichtbarkeit: 'geteilt',
			merchantNameRaw: 'Musterladen',
			purchasedAt: new Date('2026-12-05T10:00:00Z'),
			totalGrossCents: 1000
		})
		.returning({ id: receipts.id });
	await d.insert(receiptItems).values([
		{ receiptId: bon.id, lineNo: 1, rawText: 'Milch', totalPriceCents: 229 },
		{ receiptId: bon.id, lineNo: 2, rawText: 'Brot', totalPriceCents: 119 },
		{ receiptId: bon.id, lineNo: 3, rawText: 'Rabatt', lineType: 'discount', totalPriceCents: -20, appliesToLine: 2 },
		{ receiptId: bon.id, lineNo: 4, rawText: 'Kaese', totalPriceCents: 672 }
	]);
	const fuer = Object.fromEntries((opts.senden ?? [1, 2]).map((n) => [n, b.haushaltId]));
	await anwenden(d, a.k, bon.id, fuer, true);
	const [z] = await d.select().from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, bon.id));
	return { a, b, mitglied, verbindungId: verbindung.id, bonId: bon.id, zuordnungId: z.id, zielBonId: z.zielReceiptId! };
}

type Rumpf = ReturnType<typeof korrekturenSchema.parse>;

async function rumpf(d: Tx, bonId: string, fuer: Record<number, string | null> = {}): Promise<Rumpf> {
	const [kopf] = await d.select().from(receipts).where(eq(receipts.id, bonId));
	const zeilen = await d.select().from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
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

async function speichern(d: Tx, k: Zugriffskontext, bonId: string, r: Rumpf, bestaetigen = false) {
	const [kopf] = await d.select({ status: receipts.status }).from(receipts).where(eq(receipts.id, bonId));
	return korrekturenAnwenden(d, bonId, r, { bestaetigen, userId: k.nutzerId, ausStatus: kopf.status, k });
}

async function anwenden(d: Tx, k: Zugriffskontext, bonId: string, fuer: Record<number, string | null>, bestaetigen: boolean) {
	return speichern(d, k, bonId, await rumpf(d, bonId, fuer), bestaetigen);
}

/** Pruefregel des Entwurfs (wie in senden.db.test.ts). */
async function pruefregel(d: Tx | V, bonId: string): Promise<number> {
	const [quelle] = await d.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, bonId));
	const ziele = await d
		.select({ status: receipts.status, beiUns: beiUnsCents, summe: receipts.totalGrossCents })
		.from(receipts)
		.where(inArray(receipts.zuordnungId, d.select({ id: zuordnungen.id }).from(zuordnungen).where(eq(zuordnungen.quelleReceiptId, bonId))));
	return (quelle.c ?? 0) + ziele.reduce((s, z) => s + (z.status === 'confirmed' ? (z.beiUns ?? 0) : z.status === 'eingang' ? (z.summe ?? 0) : 0), 0);
}

const zuordnung = async (d: Tx, id: string) => (await d.select().from(zuordnungen).where(eq(zuordnungen.id, id)))[0];
const bonDa = async (d: Tx, id: string) => (await d.select({ id: receipts.id }).from(receipts).where(eq(receipts.id, id))).length === 1;
const beiUns = async (d: Tx, id: string) => (await d.select({ c: beiUnsCents }).from(receipts).where(eq(receipts.id, id)))[0].c;
/** Fehler einer Funktion in einem Savepoint fangen, damit die aeussere Transaktion weiterlaeuft. */
const fang = (d: Tx, f: (innen: Tx) => Promise<unknown>) => d.transaction((innen) => f(innen as Tx)).catch((e: unknown) => e);

describe.skipIf(!RUN)('Eingang: annehmen, ablehnen, zurücknehmen', () => {
	it('annehmen setzt den Ziel-Bon auf confirmed und die Zuordnung auf angenommen + angefasst', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx, { modus: 'fragen' });
			expect(await eingangAnnehmen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('ok');
			const [ziel] = await tx.select().from(receipts).where(eq(receipts.id, s.zielBonId));
			expect(ziel).toMatchObject({ status: 'confirmed', confirmedBy: s.b.nutzerId });
			const z = await zuordnung(tx, s.zuordnungId);
			expect(z.status).toBe('angenommen');
			expect(z.angefasstAm).not.toBeNull();
			expect(await eingangAnnehmen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('schon-entschieden');
			expect(await pruefregel(tx, s.bonId)).toBe(1000);
		}));

	it('Mitglied des Ziels darf nicht annehmen/ablehnen; fremder Haushalt → unbekannt', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx, { modus: 'fragen' });
			await expect(eingangAnnehmen(s.mitglied, s.zuordnungId, tx as unknown as V)).rejects.toThrow(KeineBerechtigung);
			await expect(eingangAblehnen(s.mitglied, s.zuordnungId, tx as unknown as V)).rejects.toThrow(KeineBerechtigung);
			// Der Absender ist nicht das Ziel
			expect(await eingangAnnehmen(s.a.k, s.zuordnungId, tx as unknown as V)).toBe('unbekannt');
		}));

	it('ablehnen (offen und angenommen) → Ziel-Bon weg, Zeilen zählen wieder beim Absender, Zuordnung abgelehnt', () =>
		zurueckgerollt(async (tx) => {
			for (const modus of ['fragen', 'direkt'] as const) {
				const s = await aufbau(tx, { modus });
				expect(await beiUns(tx, s.bonId)).toBe(1000 - 328);
				expect(await eingangAblehnen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('ok');
				expect(await bonDa(tx, s.zielBonId)).toBe(false);
				expect((await zuordnung(tx, s.zuordnungId)).status).toBe('abgelehnt');
				expect(await beiUns(tx, s.bonId)).toBe(1000);
				// Die Zeilen des Absenders zeigen weiter auf die (abgelehnte) Zuordnung — daraus liest die Pruefansicht „abgelehnt“.
				const quelle = await tx.select({ z: receiptItems.zuordnungId }).from(receiptItems).where(eq(receiptItems.receiptId, s.bonId)).orderBy(asc(receiptItems.lineNo));
				expect(quelle.map((q) => q.z)).toEqual([s.zuordnungId, s.zuordnungId, s.zuordnungId, null]);
				expect(await pruefregel(tx, s.bonId)).toBe(1000);
				expect(await eingangAblehnen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('unbekannt');
			}
		}));

	it('ablehnen nach Papierkorb (eigenständig) oder endgültigem Löschen des Quell-Bons → eigenstaendig, nichts geändert', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			await tx.update(zuordnungen).set({ eigenstaendigAm: new Date() }).where(eq(zuordnungen.id, s.zuordnungId));
			expect(await eingangAblehnen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('eigenstaendig');
			expect(await bonDa(tx, s.zielBonId)).toBe(true);
			expect((await zuordnung(tx, s.zuordnungId)).status).toBe('angenommen');

			const t = await aufbau(tx);
			await tx.delete(receipts).where(eq(receipts.id, t.bonId));
			expect((await zuordnung(tx, t.zuordnungId)).quelleReceiptId).toBeNull();
			expect(await eingangAblehnen(t.b.k, t.zuordnungId, tx as unknown as V)).toBe('eigenstaendig');
			expect(await bonDa(tx, t.zielBonId)).toBe(true);
		}));

	it('ablehnen nach Trennen der Verbindung → ok', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			expect(await verbindungTrennen(s.a.k, s.verbindungId, tx as unknown as V)).toBe('ok');
			expect(await bonDa(tx, s.zielBonId)).toBe(true);
			expect(await eingangAblehnen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('ok');
			expect(await beiUns(tx, s.bonId)).toBe(1000);
		}));

	it('zurücknehmen bei direkt ohne Anfassen → ok; Positionen zählen wieder beim Absender', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			expect(await zuordnungZuruecknehmen(s.a.k, s.zuordnungId, tx as unknown as V)).toBe('ok');
			expect(await bonDa(tx, s.zielBonId)).toBe(false);
			expect((await zuordnung(tx, s.zuordnungId)).status).toBe('zurueckgenommen');
			expect(await beiUns(tx, s.bonId)).toBe(1000);
			const fuer = await tx.select({ f: receiptItems.fuerHouseholdId }).from(receiptItems).where(eq(receiptItems.receiptId, s.bonId));
			expect(fuer.every((z) => z.f === null)).toBe(true);
			// Das Ziel kann nicht zuruecknehmen, ein zweites Mal gibt es nicht
			expect(await zuordnungZuruecknehmen(s.b.k, s.zuordnungId, tx as unknown as V)).toBe('unbekannt');
			expect(await zuordnungZuruecknehmen(s.a.k, s.zuordnungId, tx as unknown as V)).toBe('unbekannt');
		}));

	it('Bon-Scanner des Absenders darf nicht zurücknehmen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			await expect(zuordnungZuruecknehmen({ ...s.a.k, rolle: 'bon_scanner' }, s.zuordnungId, tx as unknown as V)).rejects.toThrow(KeineBerechtigung);
		}));

	it('nach Kategorieänderung im Ziel → angefasst; Ansehen allein ist kein Anfassen', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			// Ansehen
			await zielBonGesehen(s.b.k, s.zielBonId, tx as unknown as V);
			const gesehen = await zuordnung(tx, s.zuordnungId);
			expect(gesehen.gesehenAm).not.toBeNull();
			expect(gesehen.angefasstAm).toBeNull();
			// Kategorie aendern (wie jeder Bon)
			const [kat] = await tx.select({ id: categories.id }).from(categories).limit(1);
			const r = await rumpf(tx, s.zielBonId);
			r.items[0] = { ...r.items[0], categoryId: kat.id };
			await speichern(tx, s.b.k, s.zielBonId, r);
			const [zeile] = await tx.select({ c: receiptItems.categoryId }).from(receiptItems).where(and(eq(receiptItems.receiptId, s.zielBonId), eq(receiptItems.lineNo, 1)));
			expect(zeile.c).toBe(kat.id);
			expect((await zuordnung(tx, s.zuordnungId)).angefasstAm).not.toBeNull();
			expect(await zuordnungZuruecknehmen(s.a.k, s.zuordnungId, tx as unknown as V)).toBe('angefasst');
			expect(await bonDa(tx, s.zielBonId)).toBe(true);
		}));

	it('Ziel-Bon: geänderter Preis, Text, gelöschte Zeile, privat oder Kopf → KorrekturVerfehlt(ziel); im Eingang auch die Kategorie', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const varianten: ((r: Rumpf) => Rumpf)[] = [
				(r) => ({ ...r, items: r.items.map((i, n) => (n === 0 ? { ...i, totalPriceCents: 1 } : i)) }),
				(r) => ({ ...r, items: r.items.map((i, n) => (n === 0 ? { ...i, rawText: 'Anders' } : i)) }),
				(r) => ({ ...r, items: r.items.map((i, n) => (n === 0 ? { ...i, quantity: '2' } : i)) }),
				(r) => ({ ...r, items: r.items.filter((_, n) => n !== 0).map((i, n) => ({ ...i, lineNo: n + 1, appliesToLine: i.appliesToLine === null ? null : 1 })), geloescht: [r.items[0].id!] }),
				(r) => ({ ...r, receipt: { ...r.receipt, privatBehalten: true } }),
				(r) => ({ ...r, receipt: { ...r.receipt, merchantNameRaw: 'Anderer Laden' } }),
				(r) => ({ ...r, receipt: { ...r.receipt, purchasedAt: '2026-11-01T10:00:00Z' } })
			];
			for (const v of varianten) {
				const r = v(await rumpf(tx, s.zielBonId));
				const f = await fang(tx, (innen) => speichern(innen, s.b.k, s.zielBonId, r));
				expect(f).toBeInstanceOf(KorrekturVerfehlt);
				expect(f).toMatchObject({ art: 'ziel' });
			}
			// Offen im Eingang: gar nichts aenderbar, auch die Kategorie nicht
			const o = await aufbau(tx, { modus: 'fragen' });
			const [kat] = await tx.select({ id: categories.id }).from(categories).limit(1);
			const r = await rumpf(tx, o.zielBonId);
			r.items[0] = { ...r.items[0], categoryId: kat.id };
			const f = await fang(tx, (innen) => speichern(innen, o.b.k, o.zielBonId, r));
			expect(f).toMatchObject({ art: 'ziel' });
		}));

	it('Kopf-Korrektur am Quell-Bon erreicht den Ziel-Bon', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			const r = await rumpf(tx, s.bonId);
			r.receipt = { ...r.receipt, merchantNameRaw: 'Anderer Laden', purchasedAt: '2026-11-30T09:15:00Z' };
			await speichern(tx, s.a.k, s.bonId, r);
			const [ziel] = await tx.select().from(receipts).where(eq(receipts.id, s.zielBonId));
			expect(ziel.merchantNameRaw).toBe('Anderer Laden');
			expect(ziel.purchasedAt?.toISOString()).toBe('2026-11-30T09:15:00.000Z');
			expect(ziel.totalGrossCents).toBe(328);
			// Ein eigenstaendiger Ziel-Bon bekommt nichts mehr
			await tx.update(zuordnungen).set({ eigenstaendigAm: new Date() }).where(eq(zuordnungen.id, s.zuordnungId));
			const r2 = await rumpf(tx, s.bonId);
			r2.receipt = { ...r2.receipt, merchantNameRaw: 'Dritter Laden' };
			await speichern(tx, s.a.k, s.bonId, r2);
			const [danach] = await tx.select({ m: receipts.merchantNameRaw }).from(receipts).where(eq(receipts.id, s.zielBonId));
			expect(danach.m).toBe('Anderer Laden');
		}));

	it('Verwerfen eines gebundenen Ziel-Bons: Hochlader ohne Entscheidungsrecht → 403, eigenständig geht es normal', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			// Der Absender ist Hochlader des Ziel-Bons — auch als Mitglied im Ziel darf er ihn nicht verwerfen.
			await tx.insert(householdMembers).values({ householdId: s.b.haushaltId, userId: s.a.nutzerId, rolle: 'mitglied', standard: false });
			const hochlader: Zugriffskontext = { haushaltId: s.b.haushaltId, nutzerId: s.a.nutzerId, rolle: 'mitglied' };
			expect(await inPapierkorbLegen(tx as unknown as V, hochlader, s.zielBonId, true)).toMatchObject({ ok: false, status: 403 });
			expect(await bonDa(tx, s.zielBonId)).toBe(true);
			await tx.update(zuordnungen).set({ eigenstaendigAm: new Date() }).where(eq(zuordnungen.id, s.zuordnungId));
			expect(await inPapierkorbLegen(tx as unknown as V, s.b.k, s.zielBonId, true)).toEqual({ ok: true });
			expect((await tx.select({ s: receipts.status }).from(receipts).where(eq(receipts.id, s.zielBonId)))[0].s).toBe('verworfen');
		}));

	it('Review Focus 1: Mitglied des Ziels sieht den Quell-Bon nicht (bonLaden → null)', () =>
		zurueckgerollt(async (tx) => {
			const s = await aufbau(tx);
			expect(await bonLaden(tx as unknown as V, s.b.k, s.bonId)).toBeNull();
			expect(await bonLaden(tx as unknown as V, s.mitglied, s.bonId)).toBeNull();
			expect(await bonLaden(tx as unknown as V, s.mitglied, s.zielBonId)).not.toBeNull();
		}));
});

// ---- Festgeschriebene Faelle: Wettlauf ueber zwei Verbindungen und die echten Routen ----

const angelegt = { haushalte: [] as string[], nutzer: [] as string[] };

async function echtAufbau(modus: Modus) {
	return aufbau(db as unknown as Tx, {
		modus,
		merke: (h, u) => {
			angelegt.haushalte.push(...h);
			angelegt.nutzer.push(...u);
		}
	});
}

afterAll(async () => {
	if (!RUN) return;
	if (angelegt.haushalte.length === 0) return;
	await db.delete(receipts).where(inArray(receipts.householdId, angelegt.haushalte));
	await db.delete(householdMembers).where(inArray(householdMembers.householdId, angelegt.haushalte));
	await db.delete(households).where(inArray(households.id, angelegt.haushalte));
	await db.delete(users).where(inArray(users.id, angelegt.nutzer));
});

describe.skipIf(!RUN)('Eingang festgeschrieben', () => {
	it('Review Focus 4: zurücknehmen und annehmen gleichzeitig → genau eines ok, Prüfregel hält', async () => {
		for (let runde = 0; runde < 3; runde++) {
			const s = await echtAufbau('fragen');
			const [zurueck, annehmen] = await Promise.all([zuordnungZuruecknehmen(s.a.k, s.zuordnungId), eingangAnnehmen(s.b.k, s.zuordnungId)]);
			const oks = [zurueck, annehmen].filter((e) => e === 'ok');
			expect(oks).toHaveLength(1);
			if (zurueck === 'ok') expect(annehmen).toBe('schon-entschieden');
			else expect(zurueck).toBe('angefasst');
			expect(await pruefregel(db, s.bonId)).toBe(1000);
		}
	});

	it('Review Focus 4: zurücknehmen und Kategorie ändern gleichzeitig → nie beides', async () => {
		const [kat] = await db.select({ id: categories.id }).from(categories).limit(1);
		for (let runde = 0; runde < 3; runde++) {
			const s = await echtAufbau('direkt');
			const r = await rumpf(db as unknown as Tx, s.zielBonId);
			r.items[0] = { ...r.items[0], categoryId: kat.id };
			const [zurueck, aendern] = await Promise.allSettled([
				zuordnungZuruecknehmen(s.a.k, s.zuordnungId),
				db.transaction((tx) => speichern(tx as Tx, s.b.k, s.zielBonId, r))
			]);
			const zurueckOk = zurueck.status === 'fulfilled' && zurueck.value === 'ok';
			const aenderungOk = aendern.status === 'fulfilled';
			expect(zurueckOk !== aenderungOk).toBe(true);
			expect(await pruefregel(db, s.bonId)).toBe(1000);
		}
	});

	// Abschlusspruefung R2a, I2: zwei Fenster am selben bestaetigten Quell-Bon. Fenster 1 schickt
	// Zeile 4 ab; Fenster 2 hat den Bon vorher geladen und aendert den Preis derselben Zeile. Ohne
	// Sperre am Kopf las Fenster 2 den alten Bestand, wartete nur an der Zeile und schrieb danach
	// den Preis — Absender-Zeile und Ziel-Kopie gingen auseinander.
	it('zwei Speichervorgänge am bestätigten Quell-Bon: der zweite sieht die abgeschickte Zeile', async () => {
		const s = await echtAufbau('direkt');
		const fenster1 = await rumpf(db as unknown as Tx, s.bonId, { 4: s.b.haushaltId });
		const fenster2 = await rumpf(db as unknown as Tx, s.bonId);
		fenster2.items[3] = { ...fenster2.items[3], totalPriceCents: 700 };
		let freigeben!: () => void;
		const tor = new Promise<void>((r) => (freigeben = r));
		let gespeichert!: () => void;
		const erstesFertig = new Promise<void>((r) => (gespeichert = r));
		const erstes = db.transaction(async (tx) => {
			await speichern(tx as Tx, s.a.k, s.bonId, fenster1);
			gespeichert();
			await tor;
		});
		await erstesFertig;
		const zweites = db.transaction((tx) => speichern(tx as Tx, s.a.k, s.bonId, fenster2)).then(
			() => 'gespeichert',
			(e: unknown) => e
		);
		await new Promise((r) => setTimeout(r, 300));
		freigeben();
		await erstes;
		const ergebnis = await zweites;
		expect(ergebnis).toBeInstanceOf(KorrekturVerfehlt);
		expect((ergebnis as KorrekturVerfehlt).art).toBe('abgeschickt');
		const [kaese] = await db.select({ c: receiptItems.totalPriceCents }).from(receiptItems).where(and(eq(receiptItems.receiptId, s.bonId), eq(receiptItems.lineNo, 4)));
		expect(kaese.c).toBe(672);
		expect(await pruefregel(db, s.bonId)).toBe(1000);
	});

	it('Review Focus 1: Bildroute und PUT auf den Quell-Bon → 404 für das Ziel', async () => {
		const s = await echtAufbau('direkt');
		const locals = { user: { id: s.mitglied.nutzerId }, zugriff: s.mitglied } as unknown as App.Locals;
		const { GET } = await import('../../../routes/receipts/[id]/image/+server');
		const { PUT } = await import('../../../routes/api/receipts/[id]/+server');
		const bild = await (GET as (e: unknown) => Promise<Response>)({ params: { id: s.bonId }, url: new URL('http://x/'), locals }).catch((e) => e);
		expect(bild).toMatchObject({ status: 404 });
		const r = await rumpf(db as unknown as Tx, s.bonId);
		const put = await (PUT as (e: unknown) => Promise<Response>)({
			params: { id: s.bonId },
			request: new Request('http://x/', { method: 'PUT', body: JSON.stringify(r) }),
			locals
		}).catch((e) => e);
		expect(put).toMatchObject({ status: 404 });
		// Nichts am Quell-Bon veraendert
		const [quelle] = await db.select({ m: receipts.merchantNameRaw }).from(receipts).where(eq(receipts.id, s.bonId));
		expect(quelle.m).toBe('Musterladen');
	});
});

