import { and, asc, count, desc, eq, exists, gte, ilike, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { bildVersion } from '$lib/bons/anzeige';
import type { db as Db } from '$lib/server/db';
import { receipts, receiptItems, receiptStatus, haushaltVerbindungen, households, users, zuordnungen } from '$lib/server/db/schema';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import { monatsgrenzen } from '$lib/server/zeit';
import { sichtbareBons } from '$lib/server/zugriff/sichtbar';
import { darfBonVerwerfen, type Zugriffskontext } from '$lib/server/zugriff/kontext';
import { ohneAbgeschickte, vormerkungenAnzahl } from '$lib/server/zuordnung/sperren';
import { abgegebenJeZiel } from '$lib/server/zuordnung/zaehlen';
import { ungeseheneZaehlen } from '$lib/server/zuordnung/eingangsliste';

/**
 * Die eine Liste hinter Posteingang und Bons. Beide Seiten unterscheiden sich nur im
 * Vorfilter: der Posteingang beginnt mit "braucht dich", das Archiv mit "alle, dieser
 * Monat". Alles, was entscheidet (Filter aus der URL, Statuslisten, Zaehler), ist eine
 * reine Funktion mit Test; die Abfrage selbst ist duenn.
 */
export type ReceiptStatus = (typeof receipts.$inferSelect)['status'];
export type StatusFilter = 'brauchtDich' | 'wirdGelesen' | 'fehlgeschlagen' | 'bestaetigt' | 'automatisch' | 'alle' | 'papierkorb';

export type ListenFilter = {
	status: StatusFilter;
	monat: string | null;
	haendler: string | null;
	suche: string | null;
};

export type BonZeile = {
	id: string;
	status: ReceiptStatus;
	merchant: string | null;
	purchasedAt: Date | null;
	createdAt: Date;
	totalGrossCents: number | null;
	problems: string[] | null;
	failureReason: string | null;
	/** Regel B: ohne Menschen bestaetigt (Kennzeichen „automatisch bestätigt“). */
	autoBestaetigt: boolean;
	source: (typeof receipts.$inferSelect)['source'];
	positionen: number;
	/** Seit wann im Papierkorb — null ausserhalb. */
	verworfenAm: Date | null;
	/** Darf dieser Mensch ihn verwerfen, zurueckholen, loeschen (darfBonVerwerfen)? */
	darfVerwerfen: boolean;
	/** Fuer die Bildadresse (`?v=`): aendert sich, wenn das Bild bearbeitet wird. */
	/** R2a: null = Bon ohne Bild (Ziel-Bon). */
	bildVersion: string | null;
	/** R2a: an andere Haushalte abgegeben (offen oder angenommen), je Ziel — „davon 0,99 € an Zentrale“. */
	abgegeben: { haushalt: string; cents: number }[];
	/** R2a: Ziel-Bon — von welchem Haushalt, von wem. null bei eigenen Bons. */
	von: { haushalt: string; person: string | null } | null;
};

/**
 * `brauchtDich`: genau der Filter darunter (review + failed). `anfragen` (R2a): offene eingehende
 * Verbindungsanfragen — nur fuer Besitzer/Verwalter. `eingang` (R2a): offene und ungesehene
 * Ziel-Bons, fuer alle Nicht-Scanner. Beide haben im Posteingang eigene Karten.
 * `posteingang`: die Zahl am Posteingang — alles zusammen, was wartet oder neu ist.
 */
export type Zaehler = {
	brauchtDich: number;
	wirdGelesen: number;
	fehlgeschlagen: number;
	bestaetigt: number;
	papierkorb: number;
	anfragen: number;
	eingang: number;
	posteingang: number;
};

const STATUS_FILTER: readonly StatusFilter[] = ['brauchtDich', 'wirdGelesen', 'fehlgeschlagen', 'bestaetigt', 'automatisch', 'alle', 'papierkorb'];

/**
 * "Braucht dich" ist review UND failed — beides wartet auf einen Menschen. pending und
 * extracting warten auf die Maschine. Dieselbe Abgrenzung, die der Posteingang schon
 * bisher fuer "warten auf dich" gezogen hat. `null` heisst: nicht nach Status filtern.
 */
export function statusListe(f: StatusFilter): ReceiptStatus[] {
	switch (f) {
		case 'brauchtDich':
			return ['review', 'failed'];
		case 'wirdGelesen':
			return ['pending', 'extracting'];
		case 'fehlgeschlagen':
			return ['failed'];
		case 'bestaetigt':
			return ['confirmed'];
		case 'automatisch':
			// Regel B: bestaetigt UND ohne Menschen — die zweite Bedingung setzt listeLaden.
			return ['confirmed'];
		case 'alle':
			// Alles ausser dem Papierkorb — der hat seinen eigenen Filter. Aus dem Enum
			// abgeleitet: ein neuer Status faellt sonst still aus „alle" heraus (2.5).
			return receiptStatus.enumValues.filter((s) => s !== 'verworfen');
		case 'papierkorb':
			return ['verworfen'];
	}
}

function leerZuNull(wert: string | null): string | null {
	const w = wert?.trim() ?? '';
	return w === '' ? null : w;
}

/**
 * Liest die Filter aus der URL. Ein unbrauchbarer Wert faellt auf den Standard zurueck
 * UND erzeugt einen Hinweis, den die Seite anzeigt — nie still. Sonst glaubt der
 * Mensch, er saehe den September, und sieht alles.
 */
export function filterAusQuery(
	params: URLSearchParams,
	standard: { status: StatusFilter; monat: string | null }
): { filter: ListenFilter; hinweise: string[] } {
	const hinweise: string[] = [];

	let status = standard.status;
	const rohStatus = leerZuNull(params.get('status'));
	if (rohStatus !== null) {
		if ((STATUS_FILTER as readonly string[]).includes(rohStatus)) status = rohStatus as StatusFilter;
		else hinweise.push(`Den Filter „${rohStatus}" gibt es nicht — gezeigt wird „${standard.status}".`);
	}

	let monat = standard.monat;
	const rohMonat = leerZuNull(params.get('monat'));
	if (rohMonat !== null) {
		if (monatsgrenzen(rohMonat) !== null) {
			monat = rohMonat;
		} else {
			// Zurueck auf "alle Monate", nicht auf den Standardmonat: wer einen Monat
			// eingetippt hat, wollte filtern — ein stiller Standardmonat saehe aus wie
			// sein Wunsch und waere es nicht. Der Hinweis sagt, was gezeigt wird.
			monat = null;
			hinweise.push(`„${rohMonat}" ist kein Monat (erwartet JJJJ-MM) — gezeigt werden alle Monate.`);
		}
	}

	return {
		filter: { status, monat, haendler: leerZuNull(params.get('haendler')), suche: leerZuNull(params.get('suche')) },
		hinweise
	};
}

/**
 * Vorgabe des Archivs (/receipts): alle Status, laufender Monat — ausser im Papierkorb. Dort
 * liegt ein Bon nach seinem Verwerfen 30 Tage, gleich wann er gekauft wurde; mit dem
 * Monatsfilter fehlte ein im September verworfener Bon vom August (Pruefung 27.09.2026).
 */
export function archivStandard(params: URLSearchParams, laufenderMonat: string): { status: StatusFilter; monat: string | null } {
	return { status: 'alle', monat: params.get('status') === 'papierkorb' ? null : laufenderMonat };
}

export function zaehlerAus(zeilen: { status: string; n: number }[], extra: { anfragen?: number; ungesehen?: number } = {}): Zaehler {
	const je = (s: string) => zeilen.filter((z) => z.status === s).reduce((a, z) => a + Number(z.n), 0);
	const anfragen = extra.anfragen ?? 0;
	const eingang = je('eingang') + (extra.ungesehen ?? 0);
	const pruefen = je('review') + je('failed');
	return {
		// Genau, was der Filter „Braucht dich“ zeigt (statusListe) — Chip und Liste sagen dasselbe.
		brauchtDich: pruefen,
		anfragen,
		eingang,
		posteingang: pruefen + anfragen + eingang,
		wirdGelesen: je('pending') + je('extracting'),
		fehlgeschlagen: je('failed'),
		bestaetigt: je('confirmed'),
		papierkorb: je('verworfen')
	};
}

/** `%` und `_` sind in ILIKE Platzhalter — aus der Eingabe des Menschen sollen sie Zeichen sein. */
function suchmuster(eingabe: string): string {
	return '%' + eingabe.replace(/[\\%_]/g, '\\$&') + '%';
}

/**
 * Der Zaehler MUSS dieselbe Bedingung benutzen wie die Liste, nicht bloss denselben
 * Haushalt. Sonst zaehlt er fremde private Bons mit, waehrend die Liste darunter sie
 * nicht zeigt — und wer den Unterschied sieht, sucht nach etwas, das es fuer ihn nicht
 * gibt. Eine Zahl, die etwas anderes sagt als die Liste, ist schlimmer als keine Zahl.
 */
export async function zaehlerLaden(db: typeof Db, k: Zugriffskontext): Promise<Zaehler> {
	const [zeilen, anfragen, ungesehen] = await Promise.all([
		db.select({ status: receipts.status, n: count() }).from(receipts).where(sichtbareBons(k)).groupBy(receipts.status),
		// R2a: eine Verbindungsanfrage wartet auf jemanden, der verbinden darf.
		darf(k, 'verbinden')
			? db
					.select({ n: count() })
					.from(haushaltVerbindungen)
					.where(and(eq(haushaltVerbindungen.anHouseholdId, k.haushaltId), eq(haushaltVerbindungen.status, 'angefragt')))
					.then(([z]) => Number(z?.n ?? 0))
			: Promise.resolve(0),
		ungeseheneZaehlen(db, k)
	]);
	return zaehlerAus(zeilen, { anfragen, ungesehen });
}

/**
 * Wie viele Positionen schon eine Kategorie tragen — fuer Startseite und Budgets („1 von 140").
 * Eine Stelle fuer beide, mit derselben Sichtbarkeit wie die Liste. Der Papierkorb zaehlt nicht
 * mit (2.4); ein Doppel schon — er ist ein erfasster Bon.
 */
export async function kategorienStandLaden(db: typeof Db, k: Zugriffskontext): Promise<{ mitKategorie: number; gesamt: number }> {
	const [z] = await db
		.select({ mitKategorie: count(receiptItems.categoryId), gesamt: count() })
		.from(receiptItems)
		.innerJoin(receipts, eq(receipts.id, receiptItems.receiptId))
		.where(and(sichtbareBons(k), ne(receipts.status, 'verworfen')));
	return { mitKategorie: Number(z?.mitKategorie ?? 0), gesamt: Number(z?.gesamt ?? 0) };
}

export async function listeLaden(
	db: typeof Db,
	k: Zugriffskontext,
	filter: ListenFilter
): Promise<{ bons: BonZeile[]; zaehler: Zaehler }> {
	// Kaufzeitpunkt, sonst Eingang: ein Bon, der noch gelesen wird, hat noch kein
	// purchased_at und soll trotzdem im richtigen Monat und an der richtigen Stelle stehen.
	const wann = sql`coalesce(${receipts.purchasedAt}, ${receipts.createdAt})`;

	const bedingungen = [sichtbareBons(k), inArray(receipts.status, statusListe(filter.status))];
	if (filter.status === 'automatisch') bedingungen.push(eq(receipts.autoBestaetigt, true));
	const grenzen = filter.monat ? monatsgrenzen(filter.monat) : null;
	if (grenzen) bedingungen.push(gte(wann, grenzen.von), lt(wann, grenzen.bis));
	if (filter.haendler) bedingungen.push(ilike(receipts.merchantNameRaw, suchmuster(filter.haendler)));
	if (filter.suche) {
		const muster = suchmuster(filter.suche);
		bedingungen.push(
			or(
				ilike(receipts.merchantNameRaw, muster),
				exists(
					db
						.select({ eins: sql`1` })
						.from(receiptItems)
						.where(and(eq(receiptItems.receiptId, receipts.id), ilike(receiptItems.rawText, muster)))
				)
			)!
		);
	}

	const [roh, zaehler] = await Promise.all([
		db
			.select({
				id: receipts.id,
				status: receipts.status,
				merchant: receipts.merchantNameRaw,
				purchasedAt: receipts.purchasedAt,
				createdAt: receipts.createdAt,
				totalGrossCents: receipts.totalGrossCents,
				problems: receipts.needsReviewReason,
				failureReason: receipts.failureReason,
				autoBestaetigt: receipts.autoBestaetigt,
				source: receipts.source,
				uploadedBy: receipts.uploadedBy,
				verworfenAm: receipts.verworfenAm,
				imagePath: receipts.imagePath,
				// R2a: Herkunft eines Ziel-Bons (Joins unten, links: eigene Bons haben keine Zuordnung).
				vonHaushalt: households.name,
				vonPerson: users.displayName,
				zuordnungId: receipts.zuordnungId,
				// Wie zielBonGebunden (zuordnung/eingang.ts): haengt noch am Absender — dann heisst
				// Verwerfen Ablehnen (papierkorb.ts).
				gebunden: sql<boolean>`coalesce(${zuordnungen.status} in ('offen', 'angenommen') and ${zuordnungen.eigenstaendigAm} is null and ${zuordnungen.quelleReceiptId} is not null, false)`,
				// In einer Abfrage ueber EINE Tabelle schreibt drizzle Spalten ohne Tabellennamen, und
				// ein nacktes "id" meinte in der Unterabfrage receipt_items.id — die Liste zeigte bei
				// jedem Bon 0 Positionen (07.10.2026). Seit R2a hat die Abfrage Joins, drizzle schreibt
				// `${receipts.id}` also voll aus ("receipts"."id"); ein `${receipts}.` davor waere doppelt.
				positionen: sql<number>`(select count(*)::int from ${receiptItems} where ${receiptItems.receiptId} = ${receipts.id})`
			})
			.from(receipts)
			.leftJoin(zuordnungen, eq(zuordnungen.id, receipts.zuordnungId))
			.leftJoin(households, eq(households.id, zuordnungen.vonHouseholdId))
			.leftJoin(users, eq(users.id, zuordnungen.absenderUserId))
			.where(and(...bedingungen))
			.orderBy(desc(wann))
			.limit(200),
		zaehlerLaden(db, k)
	]);

	const abgegeben = await abgegebenJeZiel(db, roh.map((b) => b.id));
	return {
		bons: roh.map(({ uploadedBy, imagePath, vonHaushalt, vonPerson, zuordnungId, gebunden, ...b }) => ({
			...b,
			// 0.16.0: Der Bon-Scanner verwirft nur eigene offene Bons — Bestaetigtes nicht, und
			// zurueckholen/endgueltig loeschen aus dem Papierkorb auch nicht (papierkorb.ts, Waechter).
			// R2a: einen gebundenen Ziel-Bon verwerfen hiesse ablehnen — das geht mit Rueckfrage ueber
			// die Eingangskarte und die Ziel-Bon-Ansicht, nicht ueber das Listenmenue.
			darfVerwerfen:
				!gebunden &&
				darfBonVerwerfen(k, uploadedBy) &&
				!(k.rolle === 'bon_scanner' && (b.status === 'confirmed' || b.status === 'verworfen')),
			bildVersion: bildVersion(imagePath),
			abgegeben: abgegeben.get(b.id) ?? [],
			von: zuordnungId && vonHaushalt ? { haushalt: vonHaushalt, person: vonPerson } : null
		})),
		zaehler
	};
}

/** Der Bon, wenn er zu diesem Haushalt gehoert — sonst `null`. Nie 403, immer 404: ein
 *  Bon eines fremden Haushalts sieht fuer den Aufrufer aus wie einer, den es nicht gibt. */
export async function bonLaden(db: typeof Db, k: Zugriffskontext, bonId: string) {
	const [bon] = await db.select().from(receipts).where(and(eq(receipts.id, bonId), sichtbareBons(k)));
	return bon ?? null;
}

/**
 * Die Positionen eines Bons, in Lesereihenfolge. Ohne eigenen Haushaltsfilter: wer diese
 * Funktion aufruft, hat den Bon schon per bonLaden geprueft und kennt seine Id bereits —
 * ein zweiter Filter auf denselben Datensatz waere Schmuck, keine Sicherung.
 */
export async function bonPositionenLaden(db: typeof Db, bonId: string) {
	return db.select().from(receiptItems).where(eq(receiptItems.receiptId, bonId)).orderBy(asc(receiptItems.lineNo));
}

/** Einen neuen Bon fuer den Haushalt aus dem Kontext anlegen. Liefert die neue Id. */
export async function bonAnlegen(
	db: typeof Db,
	k: Zugriffskontext,
	felder: {
		imagePath: string;
		thumbPath: string;
		source: (typeof receipts.$inferInsert)['source'];
		/** Bei einem E-Bon das gespeicherte PDF (0.14.0). */
		pdfPath?: string | null;
		/** Schluessel des Fotos aus der Offline-Warteschlange (0.14.0). */
		clientUploadId?: string;
		/**
		 * 0.16.0: Ohne den Schalter „privat“ ist ein neuer Bon von Anfang an geteilt — alle im
		 * Haushalt (ausser Bon-Scannern) sehen und pruefen ihn. Mit Schalter privat, und der
		 * Vorsatz steht in `privat_gewuenscht`. Ob die Rolle privat darf, prueft der Aufrufer.
		 */
		privat?: boolean;
	}
): Promise<string> {
	const [row] = await db
		.insert(receipts)
		.values({
			householdId: k.haushaltId,
			uploadedBy: k.nutzerId,
			imagePath: felder.imagePath,
			thumbPath: felder.thumbPath,
			source: felder.source,
			pdfPath: felder.pdfPath ?? null,
			...(felder.clientUploadId ? { clientUploadId: felder.clientUploadId } : {}),
			sichtbarkeit: felder.privat ? 'privat' : 'geteilt',
			privatGewuenscht: felder.privat ? true : null,
			status: 'pending'
		})
		.returning({ id: receipts.id });
	return row.id;
}

/**
 * Der Bon, den dieser Mensch schon mit diesem Upload-Schluessel angelegt hat (0.14.0) — sonst
 * null. Schickt die Offline-Warteschlange ein Foto erneut, weil die Antwort verloren ging,
 * bekommt sie diesen zurueck statt eines zweiten Bons.
 */
export async function bonZuUploadSchluessel(db: typeof Db, k: Zugriffskontext, uploadId: string): Promise<string | null> {
	const [b] = await db
		.select({ id: receipts.id })
		.from(receipts)
		.where(and(eq(receipts.uploadedBy, k.nutzerId), eq(receipts.clientUploadId, uploadId)));
	return b?.id ?? null;
}

/**
 * Markiert einen Bon als fehlgeschlagen, wenn das Einreihen in die Warteschlange nicht
 * geklappt hat. Kein Haushaltsfilter: die Id ist an dieser Stelle bereits bekannt und
 * geprueft (frisch angelegt oder ueber bonLaden/bonReaktivieren geladen).
 */
export async function bonAlsFehlgeschlagenMarkieren(
	db: typeof Db,
	bonId: string,
	reason: string,
	/** Beanstandungen von vorher wieder einsetzen — „Doch ein Bon" hat sie beim Reaktivieren geleert. */
	beanstandungen?: string[] | null
) {
	await db
		.update(receipts)
		.set({
			status: 'failed',
			failureReason: reason.slice(0, 500),
			...(beanstandungen !== undefined ? { needsReviewReason: beanstandungen } : {})
		})
		// Nur, solange er noch wartet: hat der Job es trotz Fehlermeldung in die Schlange
		// geschafft und ist schon durch, bliebe sonst ein fertiger Bon als „fehlgeschlagen" stehen.
		.where(and(eq(receipts.id, bonId), inArray(receipts.status, ['pending', 'extracting'])));
}

/**
 * Ein 'failed' Bon zurueck in die Warteschlange. `null`, wenn er nicht sichtbar ist oder
 * nicht (mehr) 'failed' — das atomare UPDATE trifft dann keine Zeile.
 */
export async function bonReaktivieren(
	db: typeof Db,
	k: Zugriffskontext,
	bonId: string
): Promise<{ id: string; vormerkungenWeg: number } | null> {
	const [reactivated] = await db
		.update(receipts)
		// Die Beanstandungen des gescheiterten Laufs gelten fuer den neuen nicht mehr — sonst
		// stuende am wartenden Bon noch „sieht nicht wie ein Kassenbon aus" (Pruefung 27.09.2026).
		.set({ status: 'pending', failureReason: null, needsReviewReason: null })
		// R2a: nie, solange Positionen an einen anderen Haushalt abgeschickt sind (zuordnung/sperren.ts).
		.where(and(eq(receipts.id, bonId), sichtbareBons(k), eq(receipts.status, 'failed'), ohneAbgeschickte()))
		.returning({
			id: receipts.id,
			// R2a: nur vorgemerkte Zuordnungen fallen weg, wenn der Worker die Positionen neu schreibt
			// (er loescht alle Zeilen des Bons). Die Zahl fuer den Hinweis — RETURNING sieht den Stand davor.
			vormerkungenWeg: vormerkungenAnzahl()
		});
	return reactivated ? { id: reactivated.id, vormerkungenWeg: reactivated.vormerkungenWeg ?? 0 } : null;
}
