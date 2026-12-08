import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '$lib/server/db';
import {
	households,
	householdMembers,
	users,
	receipts,
	einladungen,
	instanz
} from '$lib/server/db/schema';
import { pgConstraint } from '$lib/server/db/fehler';
import { stichwortSaeubern } from '$lib/server/haushalt/haushalt';
import type { Rolle } from '$lib/server/haushalt/mitglieder';

type Verbindung = typeof db;

/**
 * Die Betriebsseite arbeitet mit ZAEHLERSTAENDEN, nie mit Inhalten.
 *
 * Dass ein Haushalt 340 Bons hat, muss der Betreiber wissen duerfen — was darauf steht,
 * geht ihn nichts an. Keine Funktion in dieser Datei liest Positionen, Betraege,
 * Haendler, Produkte oder Toepfe, und keine benutzt `sichtbareBons`/`sichtbareToepfe`:
 * die beantworten die Frage „was darf ICH sehen", und hier wird sie gar nicht gestellt.
 */

const STANDARD_LAUFZEIT_TAGE = 7;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export type HaushaltsZeile = {
	id: string;
	name: string;
	mitglieder: number;
	bons: number;
	/** Davon im Papierkorb (2.4) — die Gesamtzahl bleibt, sie sperrt das Loeschen des Haushalts. */
	imPapierkorb: number;
	/** 0.16.0: Stichwort fuer den Bot, null = keins. */
	stichwort: string | null;
	angelegtAm: Date;
};

export async function haushalteUebersicht(d: Verbindung = db): Promise<HaushaltsZeile[]> {
	// Unterabfragen statt Verbunden: ein Verbund über Mitglieder und Bons zählte das
	// Kreuzprodukt (drei Mitglieder mal zehn Bons ergäben dreißig).
	// `${households}.${households.id}` statt `${households.id}`: in einer Abfrage ueber EINE
	// Tabelle schreibt drizzle Spalten ohne Tabellennamen, und ein nacktes "id" meinte in der
	// Unterabfrage die Spalte der inneren Tabelle — die Uebersicht zeigte bei jedem Haushalt
	// 0 Mitglieder und 0 Bons (gefunden 07.10.2026 mit verwaltung.db.test.ts gegen bon_test).
	return d
		.select({
			id: households.id,
			name: households.name,
			mitglieder: sql<number>`(select count(*)::int from ${householdMembers} where ${householdMembers.householdId} = ${households}.${households.id})`,
			bons: sql<number>`(select count(*)::int from ${receipts} where ${receipts.householdId} = ${households}.${households.id})`,
			imPapierkorb: sql<number>`(select count(*)::int from ${receipts} where ${receipts.householdId} = ${households}.${households.id} and ${receipts.status} = 'verworfen')`,
			stichwort: households.stichwort,
			angelegtAm: households.createdAt
		})
		.from(households)
		.orderBy(desc(households.createdAt));
}

export type NutzerZeile = {
	id: string;
	displayName: string;
	email: string;
	gesperrtAm: Date | null;
	/** 0.16.0: alle Haushalte, Namen kommagetrennt nach Name sortiert; null = keiner. */
	haushalte: string | null;
};

export async function nutzerUebersicht(d: Verbindung = db): Promise<NutzerZeile[]> {
	// Eine Zeile je Nutzer, nicht je Mitgliedschaft (seit 0.16.0 kann es mehrere geben).
	return d
		.select({
			id: users.id,
			displayName: users.displayName,
			email: users.email,
			gesperrtAm: users.gesperrtAm,
			haushalte: sql<string | null>`(select string_agg(h.name, ', ' order by h.name) from ${householdMembers} m join ${households} h on h.id = m.household_id where m.user_id = ${users}.${users.id})`
		})
		.from(users)
		.orderBy(desc(users.createdAt));
}

type NeueEinladung = { rolle: Rolle; token: string; laeuftAbAm: Date };

async function einladungEintragen(
	tx: Pick<Verbindung, 'insert'>,
	householdId: string,
	rolle: Rolle,
	betreiberUserId: string,
	tage: number
): Promise<NeueEinladung> {
	const token = randomBytes(32).toString('base64url');
	const laeuftAbAm = new Date(Date.now() + tage * 24 * 60 * 60 * 1000);
	await tx.insert(einladungen).values({
		householdId,
		tokenHash: hashToken(token),
		rolle,
		erstelltVon: betreiberUserId,
		laeuftAbAm
	});
	return { rolle, token, laeuftAbAm };
}

/**
 * Einen Haushalt anlegen und je gewuenschter Rolle eine Einladung erzeugen — OHNE selbst
 * beizutreten.
 *
 * Das ist die strukturelle Absicherung der ganzen Rolle: es gibt keine unsichtbare
 * Anwesenheit. Will der Betreiber selbst hinein, muss er eine Einladung einloesen und
 * steht danach in der Mitgliederliste wie jeder andere — und sieht auch dann keine
 * privaten Bons, weil die Sichtbarkeitsbedingung die Betriebsrolle nicht kennt.
 *
 * Ungueltiges oder vergebenes Stichwort → nichts angelegt (eine Transaktion).
 */
export async function haushaltAnlegen(
	name: string,
	stichwort: string | null,
	rollen: Rolle[],
	betreiberUserId: string,
	tage: number = STANDARD_LAUFZEIT_TAGE
): Promise<{ householdId: string; einladungen: NeueEinladung[] } | 'ungueltig' | 'vergeben'> {
	const sauber = stichwortSaeubern(stichwort);
	if (sauber === 'ungueltig') return 'ungueltig';
	try {
		return await db.transaction(async (tx) => {
			const [h] = await tx
				.insert(households)
				.values({ name, slug: randomUUID(), stichwort: sauber })
				.returning({ id: households.id });
			const neu: NeueEinladung[] = [];
			for (const rolle of rollen) neu.push(await einladungEintragen(tx, h.id, rolle, betreiberUserId, tage));
			return { householdId: h.id, einladungen: neu };
		});
	} catch (e) {
		if (pgConstraint(e) === 'households_stichwort_unique') return 'vergeben';
		throw e;
	}
}

/** Weitere Einladung fuer einen bestehenden Haushalt (z. B. einer ohne Besitzer). */
export async function betriebEinladungErzeugen(
	householdId: string,
	rolle: Rolle,
	betreiberUserId: string,
	tage: number = STANDARD_LAUFZEIT_TAGE
): Promise<NeueEinladung> {
	return einladungEintragen(db, householdId, rolle, betreiberUserId, tage);
}

export async function betriebStichwortSetzen(
	householdId: string,
	stichwort: string | null,
	d: Verbindung = db
): Promise<'ok' | 'ungueltig' | 'vergeben'> {
	const sauber = stichwortSaeubern(stichwort);
	if (sauber === 'ungueltig') return 'ungueltig';
	try {
		// Savepoint: in einer aeusseren Transaktion (Test) bricht ein Unique-Fehler sonst alles ab.
		await d.transaction(async (tx) => {
			await tx.update(households).set({ stichwort: sauber }).where(eq(households.id, householdId));
		});
		return 'ok';
	} catch (e) {
		if (pgConstraint(e) === 'households_stichwort_unique') return 'vergeben';
		throw e;
	}
}

export class HaushaltNichtLeer extends Error {}

/** Nur ein LEERER Haushalt laesst sich hier entfernen — aufraeumen muss jemand drinnen. */
export async function haushaltLoeschen(householdId: string): Promise<void> {
	await db.transaction(async (tx) => {
		const [[m], [b]] = await Promise.all([
			tx.select({ n: count() }).from(householdMembers).where(eq(householdMembers.householdId, householdId)),
			tx.select({ n: count() }).from(receipts).where(eq(receipts.householdId, householdId))
		]);
		// Zaehlt bewusst AUCH den Papierkorb: solange ein verworfener Bon (samt Bildern) im Haushalt liegt, ist er nicht leer (2.4).
		if (m.n > 0 || b.n > 0) throw new HaushaltNichtLeer();
		await tx.delete(households).where(eq(households.id, householdId));
	});
}

export class SelbstSperrung extends Error {}

/**
 * Sperren ist eine ZUGANGSFRAGE, kein Datenverlust: Bons, Mitgliedschaften und Berichte
 * bleiben unveraendert. Fuer Datenverlust gibt es „Mitglied entfernen" mit seiner
 * eigenen, ausdruecklichen Warnung.
 *
 * Der Betreiber kann sich nicht selbst sperren — sonst kaeme niemand mehr an die
 * Betriebsseite, und der einzige Weg zurueck fuehrte ueber die Datenbank.
 */
export async function nutzerSperren(zielUserId: string, betreiberUserId: string): Promise<void> {
	if (zielUserId === betreiberUserId) throw new SelbstSperrung();
	await db.update(users).set({ gesperrtAm: new Date() }).where(eq(users.id, zielUserId));
}

export async function nutzerEntsperren(zielUserId: string): Promise<void> {
	await db.update(users).set({ gesperrtAm: null }).where(eq(users.id, zielUserId));
}

/** Die eine Zeile, mit Anlegen bei Bedarf — eine fehlende Zeile heisst „Vorgabe". */
export async function selbstbedienungLesen(): Promise<boolean> {
	const [zeile] = await db.select({ an: instanz.selbstbedienung }).from(instanz).where(eq(instanz.id, 1));
	return zeile?.an ?? true;
}

export async function selbstbedienungSetzen(an: boolean): Promise<void> {
	await db
		.insert(instanz)
		.values({ id: 1, selbstbedienung: an, geaendertAm: new Date() })
		.onConflictDoUpdate({
			target: instanz.id,
			set: { selbstbedienung: an, geaendertAm: new Date() }
		});
}

/** Nur fuer die Anzeige: wie viele offene Einladungen es insgesamt gibt. */
export async function offeneEinladungen(): Promise<number> {
	const [z] = await db
		.select({ n: count() })
		.from(einladungen)
		.where(and(isNull(einladungen.eingeloestAm), sql`${einladungen.laeuftAbAm} > now()`));
	return z.n;
}

/**
 * Fuers Betriebsprotokoll: der Anzeigename des Ziels ZUM ZEITPUNKT der Aktion, vor dem
 * Loeschen bzw. Sperren gelesen. Nur Name bzw. displayName — nichts sonst. Fehlt die
 * Zeile, null (der Aufrufer nimmt dann die ID).
 */
export async function haushaltsName(householdId: string): Promise<string | null> {
	const [z] = await db.select({ name: households.name }).from(households).where(eq(households.id, householdId));
	return z?.name ?? null;
}

export async function nutzerName(userId: string): Promise<string | null> {
	const [z] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
	return z?.name ?? null;
}
