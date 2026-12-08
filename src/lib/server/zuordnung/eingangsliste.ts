import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { households, receipts, receiptItems, users, zuordnungen } from '$lib/server/db/schema';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';

export { eingangsZeile } from '$lib/bons/eingang';

/**
 * R2a: der Eingang im Posteingang des Ziels (Entwurf 2026-12-07-haushalte-r2a, „Eingang“).
 * Offene Ziel-Bons (Status `eingang`, „Jedes Mal fragen“) und bestaetigte, die noch niemand im
 * Ziel geoeffnet hat („Direkt übernehmen“: einmal als Hinweis, bis jemand hinsieht). Alle
 * Nicht-Scanner sehen ihn; der Bon-Scanner nie (Anti-Ziel).
 */
export type Eingang = {
	zuordnungId: string;
	zielReceiptId: string;
	vonHaushalt: string;
	vonPerson: string | null;
	geschaeft: string | null;
	datum: Date | null;
	positionen: number;
	cents: number;
	/** true: wartet auf Annehmen/Ablehnen. false: schon bestaetigt, nur noch ungesehen. */
	offen: boolean;
};

const LAUFEND = ['offen', 'angenommen'] as const;

function imEingang(k: Zugriffskontext) {
	return and(
		eq(zuordnungen.zielHouseholdId, k.haushaltId),
		eq(receipts.householdId, k.haushaltId),
		inArray(zuordnungen.status, [...LAUFEND]),
		or(eq(receipts.status, 'eingang'), and(eq(receipts.status, 'confirmed'), isNull(zuordnungen.gesehenAm)))
	);
}

export async function eingangLaden(db: typeof Db, k: Zugriffskontext): Promise<Eingang[]> {
	if (k.rolle === 'bon_scanner') return [];
	const zeilen = await db
		.select({
			zuordnungId: zuordnungen.id,
			zielReceiptId: receipts.id,
			vonHaushalt: households.name,
			vonPerson: users.displayName,
			geschaeft: receipts.merchantNameRaw,
			datum: receipts.purchasedAt,
			// Abfrage mit Joins: drizzle schreibt ${receipts.id} voll aus ("receipts"."id").
			positionen: sql<number>`(select count(*)::int from ${receiptItems} where ${receiptItems.receiptId} = ${receipts.id} and ${receiptItems.lineType} = 'article')`,
			cents: receipts.totalGrossCents,
			status: receipts.status
		})
		.from(zuordnungen)
		.innerJoin(receipts, eq(receipts.id, zuordnungen.zielReceiptId))
		.innerJoin(households, eq(households.id, zuordnungen.vonHouseholdId))
		.leftJoin(users, eq(users.id, zuordnungen.absenderUserId))
		.where(imEingang(k))
		.orderBy(desc(zuordnungen.createdAt));
	return zeilen.map(({ status, cents, ...e }) => ({ ...e, cents: cents ?? 0, offen: status === 'eingang' }));
}

/** Fuer den Zaehler: bestaetigte Ziel-Bons, die noch niemand geoeffnet hat (die offenen zaehlt der Status). */
export async function ungeseheneZaehlen(db: typeof Db, k: Zugriffskontext): Promise<number> {
	if (k.rolle === 'bon_scanner') return 0;
	const [z] = await db
		.select({ n: count() })
		.from(zuordnungen)
		.innerJoin(receipts, eq(receipts.id, zuordnungen.zielReceiptId))
		.where(and(imEingang(k), eq(receipts.status, 'confirmed')));
	return Number(z?.n ?? 0);
}

/** Fuer die Ziel-Bon-Ansicht: „Von {Haushalt} ({Person})“. Nie ein Verweis auf den Absender-Bon. */
export async function herkunftLaden(db: typeof Db, zuordnungId: string | null): Promise<{ haushalt: string; person: string | null } | null> {
	if (!zuordnungId) return null;
	const [h] = await db
		.select({ haushalt: households.name, person: users.displayName })
		.from(zuordnungen)
		.innerJoin(households, eq(households.id, zuordnungen.vonHouseholdId))
		.leftJoin(users, eq(users.id, zuordnungen.absenderUserId))
		.where(eq(zuordnungen.id, zuordnungId));
	return h ?? null;
}

/**
 * Fuer die Pruefansicht des Absenders: je Zuordnung (die dieser Haushalt geschickt hat) Ziel,
 * Name, Status und ob im Ziel schon angefasst — daraus Zeilenhinweise und „Zurücknehmen“.
 */
export async function zuordnungenJeId(
	db: typeof Db,
	k: Zugriffskontext,
	ids: string[]
): Promise<Map<string, { zuordnungId: string; zielId: string; haushalt: string; status: 'offen' | 'angenommen' | 'abgelehnt' | 'zurueckgenommen'; angefasst: boolean }>> {
	const eindeutig = [...new Set(ids)];
	if (eindeutig.length === 0) return new Map();
	const zeilen = await db
		.select({
			zuordnungId: zuordnungen.id,
			zielId: zuordnungen.zielHouseholdId,
			haushalt: households.name,
			status: zuordnungen.status,
			angefasstAm: zuordnungen.angefasstAm
		})
		.from(zuordnungen)
		.innerJoin(households, eq(households.id, zuordnungen.zielHouseholdId))
		.where(and(inArray(zuordnungen.id, eindeutig), eq(zuordnungen.vonHouseholdId, k.haushaltId)));
	return new Map(zeilen.map(({ angefasstAm, ...z }) => [z.zuordnungId, { ...z, angefasst: angefasstAm !== null }]));
}
