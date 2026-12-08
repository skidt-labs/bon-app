import { randomBytes, createHash } from 'node:crypto';
import { and, asc, count, eq, isNull, ne } from 'drizzle-orm';
import { db } from '../db';
import {
	einladungen,
	households,
	users,
	householdMembers,
	receipts,
	budgets,
	budgetKategorien,
	products,
	matrixPairingCodes
} from '../db/schema';
import type { Zugriffskontext } from '../zugriff/kontext';
import type { Rolle } from './mitglieder';
import { darfRolleVergeben, KeineBerechtigung } from '../zugriff/faehigkeiten';
import { verknuepfungLoesen } from '../matrix/links';
import { offeneZurueckziehen } from '../zuordnung/sperren';
import { loescheBilder } from '../storage/images';

/** 7 Tage. Lang genug, um einen Link ueber einen Chat weiterzugeben, kurz genug, dass
 *  ein liegengelassener Link nicht auf ewig gueltig bleibt. */
export const STANDARD_LAUFZEIT_TAGE = 7;

/**
 * Traegt den Einladungs-Token durch den OIDC-Umweg: `/einladung/[token]` setzt dieses
 * Cookie, wenn niemand angemeldet ist, und `auth/callback` liest es nach der Anmeldung
 * wieder aus, um zur Einladung zurueckzuleiten — genau wie `oidc_verifier`/`oidc_state`
 * (siehe auth/login und auth/callback), nur mit laengerer Gueltigkeit: der Weg ueber
 * die Anmeldestelle dauert laenger als ein Code-Tausch.
 */
export const EINLADUNG_TOKEN_COOKIE = 'einladung_token';
export const EINLADUNG_COOKIE_TTL_S = 10 * 60;

/**
 * Wird geworfen, wenn eine Aenderung eine Schutzregel verletzen wuerde (Entwurf 0.16.0):
 * der letzte Besitzer, oder — ohne Besitzer — die letzte Leitung, bleibt.
 */
export class Schutzregel extends Error {
	constructor(readonly grund: 'letzter-besitzer' | 'letzte-leitung') {
		super(
			grund === 'letzter-besitzer'
				? 'Der letzte Besitzer kann weder zurückgestuft noch entfernt werden.'
				: 'Der Haushalt braucht jemanden, der ihn leitet — die letzte Leitung kann nicht gehen.'
		);
		this.name = 'Schutzregel';
	}
}

/** Wird geworfen, wenn das Ziel-Mitglied nicht (mehr) zum Haushalt aus dem Kontext gehoert. */
export class MitgliedNichtGefunden extends Error {
	constructor() {
		super('Dieses Mitglied gehört nicht zu deinem Haushalt.');
		this.name = 'MitgliedNichtGefunden';
	}
}

/**
 * Jede Tabelle mit einer household_id-Spalte, aufgeteilt danach, wie einladungEinloesen
 * sie behandelt. Bewacht von einladungen.db.test.ts ("Vollstaendigkeit der
 * Leerheits-Pruefung") per information_schema — kommt in Aufgabe 5/6 eine neue
 * haushaltsbezogene Tabelle dazu, OHNE dass sie hier UND unten in der Zaehlung
 * beruecksichtigt wird, schlaegt dieser Test fehl. Fix-Runde 1 (Review): `products`
 * fehlte, ein Haushalt mit gewachsenem Produktkatalog aber sonst leer galt faelschlich
 * als leer und waere geloescht worden.
 */
export const HAUSHALT_TABELLEN_GEZAEHLT = [
	'budget_kategorien',
	'budgets',
	'household_members',
	'products',
	'receipts'
] as const;

/**
 * Tabellen mit household_id, die BEWUSST NICHT gezaehlt werden — mit Begruendung, damit
 * das eine Entscheidung bleibt und keine Luecke.
 */
export const HAUSHALT_TABELLEN_AUSGENOMMEN: Record<string, string> = {
	einladungen:
		'Kaskadiert beim Loeschen des Haushalts automatisch weg (onDelete: cascade) — ' +
		'eine offene, nie eingeloeste Einladung ist kein Datum, dessen Verlust zaehlt.',
	// Sammelfassung 0.11.0: fehlte seit den gespeicherten Berichten; erst die Probe gegen
	// bon_test hat es gezeigt.
	gespeicherte_berichte:
		'Kaskadiert beim Loeschen des Haushalts automatisch weg (onDelete: cascade) — ' +
		'ein gespeicherter Bericht ist nur ein Filter ueber die Bons, Toepfe und Produkte DIESES ' +
		'Haushalts. Ohne sie (sonst waere er nicht leer) zeigt er nichts und ist in Sekunden neu ' +
		'angelegt; ihn zu zaehlen, sperrte das Einloesen ohne einen Grund, den die Meldung nennt.',
	// 0.16.0 (Migration 0037): die Spalte steht nur fuer die Eindeutigkeit je Haushalt da.
	product_aliases:
		'Jede Regel haengt an einem Produkt DESSELBEN Haushalts, und Produkte werden gezaehlt — ' +
		'gibt es eine Regel, ist der Haushalt schon ueber sein Produkt nicht leer.'
};

/**
 * Nur der Hash wird gespeichert (siehe schema.ts). Normalisiert wird nichts — anders
 * als beim Matrix-Kopplungscode tippt hier niemand von Hand ab, der Token kommt per
 * Link.
 */
function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function istEinloesbar(
	e: { laeuftAbAm: Date; eingeloestAm: Date | null },
	jetzt = new Date()
): 'ok' | 'abgelaufen' | 'verbraucht' {
	if (e.eingeloestAm) return 'verbraucht';
	if (e.laeuftAbAm.getTime() <= jetzt.getTime()) return 'abgelaufen';
	return 'ok';
}

const LEITUNG: ReadonlySet<Rolle> = new Set(['besitzer', 'verwalter']);

/**
 * Die beiden Schutzregeln (Entwurf 0.16.0, „Rollen“), rein:
 *   1. Gab es Besitzer und danach keinen mehr → 'letzter-besitzer'.
 *   2. Gab es jemanden mit Besitzer- oder Verwalterrolle und danach niemanden → 'letzte-leitung'.
 * `neueRolle: null` heisst entfernen. Ein Haushalt ohne Besitzer ist erlaubt (Regel 1 greift
 * dann nicht), einer ohne jede Leitung nicht — sonst koennte ihn niemand mehr verwalten.
 */
export function schutzVerletzt(
	mitglieder: { userId: string; rolle: Rolle }[],
	aenderung: { userId: string; neueRolle: Rolle | null }
): 'letzter-besitzer' | 'letzte-leitung' | null {
	const nachher = mitglieder.flatMap((m) =>
		m.userId !== aenderung.userId ? [m.rolle] : aenderung.neueRolle === null ? [] : [aenderung.neueRolle]
	);
	const vorher = mitglieder.map((m) => m.rolle);
	if (vorher.includes('besitzer') && !nachher.includes('besitzer')) return 'letzter-besitzer';
	if (vorher.some((r) => LEITUNG.has(r)) && !nachher.some((r) => LEITUNG.has(r))) return 'letzte-leitung';
	return null;
}

/**
 * Einen Einmal-Link fuer den Beitritt zu `k.haushaltId` erzeugen. Der Klartext verlaesst
 * diese Funktion genau einmal und wird nirgends gespeichert — nur sein SHA-256-Hash
 * landet in der Datenbank (siehe schema.ts).
 */
export async function einladungErzeugen(
	k: Zugriffskontext,
	rolle: Rolle,
	tage: number = STANDARD_LAUFZEIT_TAGE
): Promise<{ token: string; laeuftAbAm: Date }> {
	if (!darfRolleVergeben(k, rolle)) throw new KeineBerechtigung();
	const token = randomBytes(32).toString('base64url');
	const laeuftAbAm = new Date(Date.now() + tage * 24 * 60 * 60 * 1000);
	await db.insert(einladungen).values({
		householdId: k.haushaltId,
		tokenHash: hashToken(token),
		rolle,
		erstelltVon: k.nutzerId,
		laeuftAbAm
	});
	return { token, laeuftAbAm };
}

/**
 * Was `/einladung/[token]` anzeigt, BEVOR ein Mensch bestaetigt. Entwertet nichts —
 * eine Linkvorschau (Matrix, WhatsApp, Mailclient) ruft eine URL auf, sobald sie in
 * einem Chat auftaucht, lange bevor ein Mensch sie sieht. Wuerde diese Funktion schon
 * entwerten, waere die Einladung tot, bevor der eingeladene Mensch sie ueberhaupt
 * geoeffnet hat. Entwertet wird ausschliesslich in einladungEinloesen.
 *
 * Liefert `null` sowohl fuer einen unbekannten als auch fuer einen nicht mehr
 * einloesbaren Token — der Unterschied ist fuer die Anzeige vor dem Einloesen ohne
 * Belang, und eine eigene Meldung fuer "unbekannt" wuerde nur verraten, dass geraten
 * wurde.
 */
export async function einladungPruefen(
	token: string
): Promise<{ householdId: string; haushaltsname: string; rolle: Rolle } | null> {
	const [zeile] = await db
		.select({
			householdId: einladungen.householdId,
			rolle: einladungen.rolle,
			laeuftAbAm: einladungen.laeuftAbAm,
			eingeloestAm: einladungen.eingeloestAm,
			haushaltsname: households.name
		})
		.from(einladungen)
		.innerJoin(households, eq(households.id, einladungen.householdId))
		.where(eq(einladungen.tokenHash, hashToken(token)));

	if (!zeile || istEinloesbar(zeile, new Date()) !== 'ok') return null;
	return { householdId: zeile.householdId, haushaltsname: zeile.haushaltsname, rolle: zeile.rolle };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Ist dieser Haushalt leer — keine Bons, Toepfe, Topf-Kategorien, Produkte und keine
 * Mitglieder ausser `ohneUserId`? Grundlage fuer das Aufloesen beim Einloesen und fuer
 * „Haushalt loeschen“ (haushalt.ts). Die Liste der Tabellen bewacht
 * HAUSHALT_TABELLEN_GEZAEHLT samt Vollstaendigkeitstest.
 */
export async function haushaltIstLeer(tx: Pick<typeof db, 'select'>, haushaltId: string, ohneUserId?: string): Promise<boolean> {
	const zaehle = async (q: Promise<{ n: number }[]>) => (await q)[0].n;
	const mitglieder = await zaehle(
		tx
			.select({ n: count() })
			.from(householdMembers)
			.where(
				ohneUserId
					? and(eq(householdMembers.householdId, haushaltId), ne(householdMembers.userId, ohneUserId))
					: eq(householdMembers.householdId, haushaltId)
			)
	);
	const [bons, toepfe, topfKategorien, produkte] = await Promise.all([
		zaehle(tx.select({ n: count() }).from(receipts).where(eq(receipts.householdId, haushaltId))),
		zaehle(tx.select({ n: count() }).from(budgets).where(eq(budgets.householdId, haushaltId))),
		zaehle(tx.select({ n: count() }).from(budgetKategorien).where(eq(budgetKategorien.householdId, haushaltId))),
		zaehle(tx.select({ n: count() }).from(products).where(eq(products.householdId, haushaltId)))
	]);
	return mitglieder + bons + toepfe + topfKategorien + produkte === 0;
}

/** Gab es fuer diesen Haushalt je eine Einladung (offen, verbraucht oder abgelaufen)? */
async function hatteEinladungen(tx: Pick<typeof db, 'select'>, haushaltId: string): Promise<boolean> {
	const [z] = await tx.select({ id: einladungen.id }).from(einladungen).where(eq(einladungen.householdId, haushaltId)).limit(1);
	return z !== undefined;
}

/**
 * Eine Einladung einloesen: der Nutzer wird ZUSAETZLICH Mitglied des Haushalts hinter dem
 * Token (seit 0.16.0; vorher zog er um).
 *
 * Laeuft in EINER Transaktion:
 *   1. Einladungszeile per FOR UPDATE sperren — ein zweiter, fast gleichzeitiger Klick
 *      wartet und sieht danach `eingeloest_am` gesetzt.
 *   2. `istEinloesbar` pruefen.
 *   3. Schon Mitglied → 'schon-mitglied', die Einladung bleibt unverbraucht (Entwurf).
 *   4. Frisch Angemeldeter — genau EINE Mitgliedschaft, und dieser Haushalt ist leer, nur
 *      seiner und hatte nie eine Einladung: der automatisch angelegte Haushalt wird aufgeloest, die neue
 *      Mitgliedschaft ist Standard. Sonst bleibt alles, die neue ist nicht Standard.
 *   5. Einladung entwerten.
 *
 * Ein unbekannter Token bekommt dieselbe Antwort wie ein abgelaufener ('abgelaufen'):
 * eine eigene Meldung fuer "unbekannt" wuerde nur verraten, dass geraten wurde.
 */
export async function einladungEinloesen(
	token: string,
	userId: string
): Promise<'ok' | 'abgelaufen' | 'verbraucht' | 'schon-mitglied'> {
	const jetzt = new Date();
	return db.transaction(async (tx) => {
		const [zeile] = await tx
			.select()
			.from(einladungen)
			.where(eq(einladungen.tokenHash, hashToken(token)))
			.for('update');
		if (!zeile) return 'abgelaufen';

		const stand = istEinloesbar(zeile, jetzt);
		if (stand !== 'ok') return stand;

		const bisher = await tx
			.select({ householdId: householdMembers.householdId })
			.from(householdMembers)
			.where(eq(householdMembers.userId, userId))
			.for('update');
		if (bisher.some((m) => m.householdId === zeile.householdId)) return 'schon-mitglied';

		let standard = bisher.length === 0;
		// Aufgeloest wird nur der AUTOMATISCH angelegte Haushalt (Erstanmeldung): leer UND nie
		// eine Einladung. Ein vom Betreiber oder per Einladung entstandener Haushalt hat immer
		// mindestens eine — er bleibt, auch wenn er noch leer ist (Abschlusspruefung C1: sonst
		// verschwand beim Einspielen ein frischer Haushalt samt offener Einladungen).
		if (
			bisher.length === 1 &&
			!(await hatteEinladungen(tx, bisher[0].householdId)) &&
			(await haushaltIstLeer(tx, bisher[0].householdId, userId))
		) {
			await tx.delete(households).where(eq(households.id, bisher[0].householdId));
			standard = true;
		}

		await tx.insert(householdMembers).values({ householdId: zeile.householdId, userId, rolle: zeile.rolle, standard });

		await tx
			.update(einladungen)
			.set({ eingeloestAm: jetzt, eingeloestVon: userId })
			.where(eq(einladungen.id, zeile.id));

		return 'ok';
	});
}

async function mitgliederGesperrt(tx: Tx, haushaltId: string) {
	return tx
		.select({ userId: householdMembers.userId, rolle: householdMembers.rolle })
		.from(householdMembers)
		.where(eq(householdMembers.householdId, haushaltId))
		.for('update');
}

/**
 * Die Rolle eines Mitglieds im eigenen Haushalt aendern. Scoped auf `k.haushaltId`:
 * `zielUserId` muss im selben Haushalt sein wie der Aufrufer, sonst wirft die Funktion
 * `MitgliedNichtGefunden` statt eine Aenderung vorzutaeuschen, die nicht stattfand.
 *
 * Lesen (Schutzregeln), Pruefen und Schreiben laufen in EINER Transaktion
 * mit `FOR UPDATE` auf allen Mitgliedszeilen des Haushalts. Review-Befund Fix-Runde 1:
 * ohne die Sperre koennten zwei Verwalter, die sich GLEICHZEITIG gegenseitig herabstufen,
 * beide auf demselben (in diesem Moment noch gueltigen) "es gibt ja noch einen zweiten"
 * lesen und beide schreiben — der Haushalt stuende danach ohne Verwalter da, genau der
 * Zustand, den schutzVerletzt() verhindern soll. Mit der Sperre serialisiert Postgres
 * die beiden Versuche: der zweite liest nach dem Commit des ersten neu und sieht dann
 * korrekt "ich bin der letzte".
 */
export async function rolleSetzen(k: Zugriffskontext, zielUserId: string, rolle: Rolle): Promise<void> {
	await db.transaction(async (tx) => {
		const mitglieder = await mitgliederGesperrt(tx, k.haushaltId);
		const ziel = mitglieder.find((m) => m.userId === zielUserId);
		if (!ziel) throw new MitgliedNichtGefunden();
		// Wer jemanden von Rolle X auf Rolle Y setzt, muss beide vergeben duerfen: ein
		// Verwalter stuft weder einen anderen Verwalter zurueck noch ernennt er einen.
		if (!darfRolleVergeben(k, ziel.rolle) || !darfRolleVergeben(k, rolle)) throw new KeineBerechtigung();
		const grund = schutzVerletzt(mitglieder, { userId: zielUserId, neueRolle: rolle });
		if (grund) throw new Schutzregel(grund);

		await tx
			.update(householdMembers)
			.set({ rolle })
			.where(and(eq(householdMembers.userId, zielUserId), eq(householdMembers.householdId, k.haushaltId)));
	});
}

/**
 * Ein Mitglied aus dem eigenen Haushalt entfernen. Berechtigt ist, wer die Rolle des Ziels
 * vergeben darf (Verwalter: Mitglied und Bon-Scanner; Besitzer: alle). Die Arbeit macht
 * `mitgliedschaftBeenden` — dort stehen Schutzregeln, Privates, Matrix und Standard.
 *
 * Der Nutzerdatensatz bleibt bestehen: geteilte Bons verweisen ueber `uploaded_by` und
 * `confirmed_by` weiter auf ihn. Ohne jede Mitgliedschaft greift bei der naechsten
 * Anmeldung `mitgliedschaftWiederherstellen()` (household.ts).
 *
 * Lesen, Pruefen und Schreiben laufen in EINER Transaktion mit `FOR UPDATE` auf allen
 * Mitgliedszeilen des Haushalts — zwei Besitzer, die sich gleichzeitig gegenseitig
 * entfernen, duerfen sich nicht beide auf denselben veralteten Stand verlassen.
 */
export async function mitgliedEntfernen(k: Zugriffskontext, zielUserId: string): Promise<void> {
	await mitgliedschaftBeenden(k.haushaltId, zielUserId, (zielRolle) => {
		if (!darfRolleVergeben(k, zielRolle)) throw new KeineBerechtigung();
	});
}

/**
 * Gemeinsamer Kern von `mitgliedEntfernen` und `austreten` (haushalt.ts): Schutzregeln
 * pruefen, Privates loeschen, Mitgliedschaft entfernen. `erlaubt` prueft die Berechtigung
 * an der Rolle des Ziels und wirft, wenn sie fehlt.
 *
 * Seit 0.16.0 kann der Mensch weitere Haushalte haben. Dann bleiben seine Matrix-Kopplung
 * und offene Kopplungscodes stehen (der Bot liefert in die uebrigen Haushalte), und war
 * die beendete Mitgliedschaft sein Standard, wird die aelteste verbliebene Standard.
 */
export async function mitgliedschaftBeenden(
	haushaltId: string,
	zielUserId: string,
	erlaubt: (zielRolle: Rolle) => void
): Promise<void> {
	let bilder: string[] = [];
	await db.transaction(async (tx) => {
		const mitglieder = await mitgliederGesperrt(tx, haushaltId);
		const ziel = mitglieder.find((m) => m.userId === zielUserId);
		if (!ziel) throw new MitgliedNichtGefunden();
		erlaubt(ziel.rolle);
		const grund = schutzVerletzt(mitglieder, { userId: zielUserId, neueRolle: null });
		if (grund) throw new Schutzregel(grund);

		/*
		 * Privates geht mit dem Menschen, Geteiltes bleibt beim Haushalt.
		 *
		 * Die privaten Bons des Ausscheidenden koennte sonst niemand mehr sehen — er
		 * selbst nicht (keine Mitgliedschaft) und sonst auch keiner (privat). Sie laegen
		 * unerreichbar in der Datenbank und in Berichten, die niemand aufrufen kann.
		 * `receipt_items` haengt per Kaskade dran, `budget_betraege` und
		 * `budget_kategorien` ebenso am Topf.
		 *
		 * Die BILDER werden hier nur eingesammelt, nicht geloescht: ein Rollback holt eine
		 * geloeschte Datei nicht zurueck. Entfernt werden sie nach dem Commit.
		 */
		const privat = and(eq(receipts.householdId, haushaltId), eq(receipts.uploadedBy, zielUserId), eq(receipts.sichtbarkeit, 'privat'));
		// R2a: auch private Bons koennen Positionen an einen verbundenen Haushalt abgeschickt haben —
		// wie beim Papierkorb: offene Eingaenge dort zurueck, angenommene bleiben eigenstaendig.
		for (const b of await tx.select({ id: receipts.id }).from(receipts).where(privat)) await offeneZurueckziehen(tx, b.id);
		const privateBons = await tx
			.delete(receipts)
			.where(privat)
			.returning({
				imagePath: receipts.imagePath,
				thumbPath: receipts.thumbPath,
				originalImagePath: receipts.originalImagePath,
				originalThumbPath: receipts.originalThumbPath,
				pdfPath: receipts.pdfPath
			});
		bilder = privateBons.flatMap((b) =>
			[b.imagePath, b.thumbPath, b.originalImagePath, b.originalThumbPath, b.pdfPath].filter((p): p is string => typeof p === 'string')
		);

		await tx
			.delete(budgets)
			.where(
				and(
					eq(budgets.householdId, haushaltId),
					eq(budgets.eigentuemerId, zielUserId),
					eq(budgets.sichtbarkeit, 'privat')
				)
			);

		const [weg] = await tx
			.delete(householdMembers)
			.where(and(eq(householdMembers.userId, zielUserId), eq(householdMembers.householdId, haushaltId)))
			.returning({ standard: householdMembers.standard });

		const [aelteste] = await tx
			.select({ id: householdMembers.id })
			.from(householdMembers)
			.where(eq(householdMembers.userId, zielUserId))
			.orderBy(asc(householdMembers.beigetretenAm))
			.limit(1);
		if (aelteste && weg.standard) {
			await tx.update(householdMembers).set({ standard: true }).where(eq(householdMembers.id, aelteste.id));
		}
		if (!aelteste) {
			// Befund R02 (Fix-Runde 3, Schicht 1 von 3): offene Kopplungscodes in DERSELBEN
			// Transaktion wie die Mitgliedschaft loeschen, sonst koennte ein vor dem
			// Ausschluss erzeugter Code in der Luecke noch eingeloest werden. Schicht 2
			// (`codeEinloesen()`) und 3 (`nutzerZuMatrixId()`) sichern zusaetzlich ab.
			await tx
				.delete(matrixPairingCodes)
				.where(and(eq(matrixPairingCodes.userId, zielUserId), isNull(matrixPairingCodes.usedAt)));
			await verknuepfungLoesen(tx, zielUserId);
		}
	});
	await loescheBilder(bilder);
}

/**
 * Was ein Entfernen kosten wuerde — fuer den Dialog, VOR dem Klick.
 *
 * "Mitglied entfernen" loescht dessen private Bons und Toepfe unwiderruflich. Das
 * ungefragt zu tun waere falsch; es ungefragt zu VERSCHWEIGEN auch. Darum nennt der
 * Dialog die Zahlen, und diese Funktion liefert sie.
 */
export async function entfernenVorschau(
	k: Zugriffskontext,
	zielUserId: string
): Promise<{ privateBons: number; privateToepfe: number }> {
	const [[bons], [toepfe]] = await Promise.all([
		db
			.select({ n: count() })
			.from(receipts)
			.where(
				and(
					eq(receipts.householdId, k.haushaltId),
					eq(receipts.uploadedBy, zielUserId),
					eq(receipts.sichtbarkeit, 'privat')
				)
			),
		db
			.select({ n: count() })
			.from(budgets)
			.where(
				and(
					eq(budgets.householdId, k.haushaltId),
					eq(budgets.eigentuemerId, zielUserId),
					eq(budgets.sichtbarkeit, 'privat')
				)
			)
	]);
	return { privateBons: bons.n, privateToepfe: toepfe.n };
}
