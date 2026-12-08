import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { households, haushaltVerbindungen, receipts, receiptItems, zuordnungen } from '$lib/server/db/schema';
import { mitwandernd } from '$lib/bons/zeilenarten';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import { verbundeneHaushalte } from './verbindungen';

/**
 * R2a Vormerken und Abschicken (Entwurf 2026-12-07-haushalte-r2a, „Zuordnen“).
 *
 * Vorgemerkt wird im Korrektur-Rumpf (`items[].fuer` → `receipt_items.fuer_household_id`),
 * abgeschickt in DERSELBEN Transaktion, die den Bon bestaetigt bzw. einen bestaetigten Bon
 * speichert (korrekturenAnwenden). Beim Abschicken entsteht im Ziel ein eigener Bon ohne Foto.
 */
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0];

export type AbschickErgebnis = { abgeschickt: { haushalt: string; positionen: number }[]; weggefallen: string[] };

/** Eine Vormerkung ist so nicht zulaessig. Die Endpunkte machen daraus `status` mit dieser Meldung. */
export class ZuordnungAbgewiesen extends Error {
	constructor(
		readonly status: 400 | 403,
		meldung: string
	) {
		super(meldung);
		this.name = 'ZuordnungAbgewiesen';
	}
}

export const NICHT_VERBUNDEN = 'Mit diesem Haushalt ist dein Haushalt nicht verbunden.';
export const KEINE_KETTEN = 'Positionen eines Bons, der von einem anderen Haushalt kam, lassen sich nicht weiterreichen.';

/** Zuordnungen, deren Zeilen beim Absender nicht mehr zaehlen — „laufend“. */
const LAUFEND = ['offen', 'angenommen'] as const;

/**
 * Die Zeilen dieses Bons, die an einer laufenden Zuordnung haengen (offen oder angenommen).
 * Ihre Vormerkung ist bedeutungslos — sie sind schon abgeschickt.
 */
export async function laufendeZeilen(tx: Pick<Tx, 'select'>, receiptId: string): Promise<Set<string>> {
	const zeilen = await tx
		.select({ id: receiptItems.id })
		.from(receiptItems)
		.innerJoin(zuordnungen, eq(zuordnungen.id, receiptItems.zuordnungId))
		.where(and(eq(receiptItems.receiptId, receiptId), inArray(zuordnungen.status, [...LAUFEND])));
	return new Set(zeilen.map((z) => z.id));
}

/**
 * Prueft die gewuenschten Vormerkungen eines Korrektur-Rumpfs und gibt je Zeile zurueck, was
 * geschrieben wird. Wirft `ZuordnungAbgewiesen`:
 * - 403 ohne `zuordnen` (Bon-Scanner),
 * - 400 an einem Ziel-Bon (keine Ketten),
 * - 400 an einen nicht verbundenen Haushalt — AUSSER die Zeile war schon so vorgemerkt und die
 *   Verbindung ist inzwischen weg: dann laesst das Abschicken sie wegfallen und sagt es
 *   (Review Focus 3).
 * Der eigene Haushalt als „für“ heisst: keine Vormerkung.
 */
export async function vormerkungenPruefen(
	tx: Tx,
	k: Zugriffskontext,
	receiptId: string,
	items: { id: string | null; lineNo: number; fuer: string | null }[],
	bestandFuer: Map<string, string | null>
): Promise<Map<number, string | null>> {
	// Ohne jede Vormerkung gibt es nichts zu pruefen — und keine Abfrage.
	if (items.every((i) => i.fuer === null)) return new Map(items.map((i) => [i.lineNo, null]));
	const [bon] = await tx
		.select({ id: receipts.id, householdId: receipts.householdId, zuordnungId: receipts.zuordnungId })
		.from(receipts)
		.where(eq(receipts.id, receiptId));
	const laufend = await laufendeZeilen(tx, bon.id);
	const gewuenscht = items.map((i) => ({
		...i,
		fuer: i.fuer === bon.householdId || (i.id !== null && laufend.has(i.id)) ? null : i.fuer
	}));
	const mitFuer = gewuenscht.filter((i) => i.fuer !== null);
	if (mitFuer.length > 0) {
		if (!darf(k, 'zuordnen')) throw new ZuordnungAbgewiesen(403, 'Positionen zuordnen darfst du in diesem Haushalt nicht.');
		if (bon.zuordnungId !== null) throw new ZuordnungAbgewiesen(400, KEINE_KETTEN);
		const verbunden = new Set((await verbundeneHaushalte(bon.householdId, tx as never)).map((v) => v.householdId));
		for (const i of mitFuer) {
			const schonSo = i.id !== null && bestandFuer.get(i.id) === i.fuer;
			if (!verbunden.has(i.fuer!) && !schonSo) throw new ZuordnungAbgewiesen(400, NICHT_VERBUNDEN);
		}
	}
	return new Map(gewuenscht.map((i) => [i.lineNo, i.fuer]));
}

/**
 * Schickt die vorgemerkten Zeilen eines (jetzt) bestaetigten Bons ab. Je Ziel-Haushalt:
 * - nicht (mehr) verbunden → Vormerkung weg, Name in `weggefallen`;
 * - offene Zuordnung dieses Bons an dieses Ziel vorhanden → Zeilen an ihren Ziel-Bon anhaengen;
 * - sonst neue Zuordnung + neuer Ziel-Bon (ein angenommener Ziel-Bon waechst nie).
 * Mitwandernde Zeilen (Pfand, Rabatt, Treue auf eine abgeschickte Artikelzeile) folgen.
 *
 * Die Verbindung wird `FOR SHARE` gelesen: ein gleichzeitiges Trennen (FOR UPDATE) wartet,
 * bis hier fertig ist, und zieht dann die offenen Zuordnungen zurueck — oder es war schneller,
 * und hier faellt die Vormerkung weg. Nie landet etwas bei einem nicht verbundenen Haushalt.
 */
export async function zuordnungenAbschicken(tx: Tx, receiptId: string, userId: string): Promise<AbschickErgebnis> {
	const ergebnis: AbschickErgebnis = { abgeschickt: [], weggefallen: [] };
	const [quelle] = await tx.select().from(receipts).where(eq(receipts.id, receiptId));
	if (!quelle || quelle.zuordnungId !== null) return ergebnis;
	const zeilen = await tx.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId)).orderBy(asc(receiptItems.lineNo));
	const laufend = await laufendeZeilen(tx, receiptId);
	const frei = zeilen.filter((z) => !laufend.has(z.id));
	const artikel = frei.filter((z) => z.fuerHouseholdId !== null && z.lineType === 'article');
	if (artikel.length === 0) return ergebnis;

	const ziele = [...new Set(artikel.map((z) => z.fuerHouseholdId!))];
	for (const ziel of ziele) {
		const [haushalt] = await tx.select({ name: households.name }).from(households).where(eq(households.id, ziel));
		const name = haushalt?.name ?? 'ein anderer Haushalt';
		const eigeneArtikel = artikel.filter((z) => z.fuerHouseholdId === ziel);
		const [verbindung] = await tx
			.select()
			.from(haushaltVerbindungen)
			.where(
				and(
					eq(haushaltVerbindungen.status, 'verbunden'),
					or(
						and(eq(haushaltVerbindungen.vonHouseholdId, quelle.householdId), eq(haushaltVerbindungen.anHouseholdId, ziel)),
						and(eq(haushaltVerbindungen.vonHouseholdId, ziel), eq(haushaltVerbindungen.anHouseholdId, quelle.householdId))
					)
				)
			)
			.for('share');
		if (!verbindung) {
			await tx.update(receiptItems).set({ fuerHouseholdId: null }).where(inArray(receiptItems.id, eigeneArtikel.map((z) => z.id)));
			ergebnis.weggefallen.push(name);
			continue;
		}
		// Eingang der ZIEL-Seite: was sie mit Geschicktem tut.
		const modus = verbindung.vonHouseholdId === ziel ? verbindung.vonEingang : verbindung.anEingang;

		const nummern = new Set(eigeneArtikel.flatMap((a) => [a.lineNo, ...mitwandernd(frei, a.lineNo)]));
		const paket = frei.filter((z) => nummern.has(z.lineNo));
		const summe = paket.reduce((s, z) => s + z.totalPriceCents, 0);

		const [offen] = await tx
			.select()
			.from(zuordnungen)
			.where(and(eq(zuordnungen.quelleReceiptId, receiptId), eq(zuordnungen.zielHouseholdId, ziel), eq(zuordnungen.status, 'offen')))
			.for('update');

		let zuordnungId: string;
		let zielBonId: string;
		let ab = 0;
		if (offen?.zielReceiptId) {
			zuordnungId = offen.id;
			zielBonId = offen.zielReceiptId;
			const [{ hoechste }] = await tx
				.select({ hoechste: sql<number>`coalesce(max(${receiptItems.lineNo}), 0)::int` })
				.from(receiptItems)
				.where(eq(receiptItems.receiptId, zielBonId));
			ab = hoechste;
			await tx
				.update(receipts)
				.set({ totalGrossCents: sql`coalesce(${receipts.totalGrossCents}, 0) + ${summe}` })
				.where(eq(receipts.id, zielBonId));
		} else {
			const direkt = modus === 'direkt';
			const [z] = await tx
				.insert(zuordnungen)
				.values({
					quelleReceiptId: receiptId,
					vonHouseholdId: quelle.householdId,
					zielHouseholdId: ziel,
					status: direkt ? 'angenommen' : 'offen',
					absenderUserId: userId
				})
				.returning({ id: zuordnungen.id });
			zuordnungId = z.id;
			const [bon] = await tx
				.insert(receipts)
				.values({
					householdId: ziel,
					uploadedBy: userId,
					merchantId: quelle.merchantId,
					merchantLocationId: quelle.merchantLocationId,
					merchantNameRaw: quelle.merchantNameRaw,
					purchasedAt: quelle.purchasedAt,
					totalGrossCents: summe,
					currency: quelle.currency,
					paymentMethod: quelle.paymentMethod,
					source: quelle.source,
					// Im Ziel geteilt — auch wenn der Absender-Bon privat ist (Entwurf).
					sichtbarkeit: 'geteilt',
					privatGewuenscht: false,
					status: direkt ? 'confirmed' : 'eingang',
					confirmedAt: direkt ? new Date() : null,
					imagePath: null,
					thumbPath: null,
					zuordnungId
				})
				.returning({ id: receipts.id });
			zielBonId = bon.id;
			await tx.update(zuordnungen).set({ zielReceiptId: zielBonId }).where(eq(zuordnungen.id, zuordnungId));
		}

		// Kopien im Ziel, ab `ab + 1` durchnummeriert; Bezuege umgeschrieben (erst ohne, dann setzen —
		// der Self-FK verlangt, dass die bezogene Zeile schon steht).
		const neu = new Map(paket.map((z, i) => [z.lineNo, ab + i + 1]));
		await tx.insert(receiptItems).values(
			paket.map((z) => ({
				receiptId: zielBonId,
				lineNo: neu.get(z.lineNo)!,
				rawText: z.rawText,
				lineType: z.lineType,
				quantity: z.quantity,
				unit: z.unit,
				unitPriceCents: z.unitPriceCents,
				totalPriceCents: z.totalPriceCents,
				vatClass: z.vatClass,
				categoryId: z.categoryId,
				categorySource: z.categorySource,
				confidence: z.confidence,
				productId: null
			}))
		);
		for (const z of paket) {
			if (z.appliesToLine === null || !neu.has(z.appliesToLine)) continue;
			await tx
				.update(receiptItems)
				.set({ appliesToLine: neu.get(z.appliesToLine)! })
				.where(and(eq(receiptItems.receiptId, zielBonId), eq(receiptItems.lineNo, neu.get(z.lineNo)!)));
		}
		await tx
			.update(receiptItems)
			.set({ zuordnungId, fuerHouseholdId: null })
			.where(inArray(receiptItems.id, paket.map((z) => z.id)));
		ergebnis.abgeschickt.push({ haushalt: name, positionen: eigeneArtikel.length });
	}
	return ergebnis;
}
