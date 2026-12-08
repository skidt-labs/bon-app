import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { householdMembers, households, sessions, rolle } from '$lib/server/db/schema';

/**
 * ABGELEITET aus dem Datenbank-Enum, nicht daneben geschrieben.
 *
 * Bis 18.09.2026 stand dieselbe Aussage zweimal da — einmal als pgEnum in schema.ts,
 * einmal als Union hier. Zwei Wahrheiten ueber dieselbe Frage halten genau so lange,
 * bis jemand eine davon aendert; danach faellt es beim naechsten Migrationslauf auf,
 * nicht beim Tippen.
 */
export type Rolle = (typeof rolle.enumValues)[number];
export type Mitgliedschaft = { householdId: string; name: string; rolle: Rolle; standard: boolean };

/**
 * Alle Haushalte eines Menschen (seit 0.16.0 beliebig viele), Standard zuerst, dann nach
 * Name — so stehen sie im Haushaltswechsler.
 */
export async function mitgliedschaftenLaden(userId: string): Promise<Mitgliedschaft[]> {
	return db
		.select({
			householdId: householdMembers.householdId,
			name: households.name,
			rolle: householdMembers.rolle,
			standard: householdMembers.standard
		})
		.from(householdMembers)
		.innerJoin(households, eq(households.id, householdMembers.householdId))
		.where(eq(householdMembers.userId, userId))
		.orderBy(desc(householdMembers.standard), asc(households.name));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function istMitglied(d: Pick<typeof db, 'select'>, userId: string, haushaltId: string): Promise<boolean> {
	// Kommt aus einem Formularfeld: keine UUID → Postgres wuerde werfen (500). Kein Mitglied.
	if (!UUID.test(haushaltId)) return false;
	const [z] = await d
		.select({ id: householdMembers.householdId })
		.from(householdMembers)
		.where(and(eq(householdMembers.userId, userId), eq(householdMembers.householdId, haushaltId)));
	return z !== undefined;
}

/**
 * Stellt den aktiven Haushalt DIESER Sitzung um (Entwurf: Ansatz A). Andere Geraete
 * desselben Menschen bleiben, wo sie sind. Die Sitzung muss dem Menschen gehoeren und er
 * muss Mitglied im Ziel sein — sonst 'kein-mitglied' und nichts aendert sich.
 */
export async function haushaltWechseln(
	sessionId: string,
	userId: string,
	haushaltId: string
): Promise<'ok' | 'kein-mitglied'> {
	if (!(await istMitglied(db, userId, haushaltId))) return 'kein-mitglied';
	const geaendert = await db
		.update(sessions)
		.set({ haushaltId })
		.where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
		.returning({ id: sessions.id });
	return geaendert.length === 1 ? 'ok' : 'kein-mitglied';
}

/**
 * Macht `haushaltId` zum Standardhaushalt — dorthin fuehrt jede neue Anmeldung und der
 * Bot ohne Stichwort. Eine Transaktion: erst alle aus, dann das Ziel an; der Teilindex
 * `household_members_ein_standard` laesst nie zwei zu.
 */
export async function standardSetzen(userId: string, haushaltId: string): Promise<'ok' | 'kein-mitglied'> {
	return db.transaction(async (tx) => {
		if (!(await istMitglied(tx, userId, haushaltId))) return 'kein-mitglied';
		await tx.update(householdMembers).set({ standard: false }).where(eq(householdMembers.userId, userId));
		await tx
			.update(householdMembers)
			.set({ standard: true })
			.where(and(eq(householdMembers.userId, userId), eq(householdMembers.householdId, haushaltId)));
		return 'ok';
	});
}

export type Mitglied = { userId: string; rolle: Rolle };

/**
 * Alle Mitglieder eines Haushalts mit ihrer Rolle — die Grundlage der
 * Letzter-Verwalter-Pruefung in haushalt/einladungen.ts (rolleSetzen, mitgliedEntfernen,
 * einladungEinloesen). Ohne den vollstaendigen Bestand liesse sich nicht entscheiden, ob
 * ein bestimmtes Mitglied der EINZIGE Verwalter ist.
 */
export async function mitgliederEinesHaushalts(haushaltId: string): Promise<Mitglied[]> {
	return db
		.select({ userId: householdMembers.userId, rolle: householdMembers.rolle })
		.from(householdMembers)
		.where(eq(householdMembers.householdId, haushaltId));
}
