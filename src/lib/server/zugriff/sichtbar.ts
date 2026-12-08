import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { receipts, budgets } from '$lib/server/db/schema';
import type { Zugriffskontext } from './kontext';

/**
 * ACHTUNG: Die Rolle kann Sicht nur EINSCHRAENKEN, nie erweitern (0.16.0).
 * Ein Besitzer oder Verwalter sieht nicht mehr als ein Mitglied — er darf nur mehr tun.
 * Einzige Einschraenkung: der Bon-Scanner sieht nur, was er selbst hochgeladen hat, und
 * keine Toepfe. Tests in sichtbar.test.ts halten beides fest.
 */

/**
 * Welche Bons dieser Mensch sehen darf.
 *
 * Zwei Achsen, keine dritte: der Haushalt (harte Mandantengrenze) UND die Sichtbarkeit.
 * Ein Bon ist sichtbar, wenn er geteilt ist ODER wenn er dem Anfragenden selbst gehoert.
 * `uploaded_by` ist der Eigentuemer. Seit 0.16.0 ist ein neuer Bon von Anfang an geteilt,
 * ausser er wurde „privat“ hochgeladen (bons/liste.ts, bonAnlegen).
 *
 * Der Bon-Scanner prueft nicht und sieht deshalb nur seine eigenen Bons — auch geteilte
 * anderer nicht.
 */
export function sichtbareBons(k: Zugriffskontext): SQL {
	// R2a: Ziel-Bons nie — ihr Hochlader ist die absendende Person, und die kann im Ziel
	// Bon-Scanner sein (Anti-Ziel „Ein Bon-Scanner sieht Eingänge“).
	if (k.rolle === 'bon_scanner')
		return and(eq(receipts.householdId, k.haushaltId), eq(receipts.uploadedBy, k.nutzerId), isNull(receipts.zuordnungId))!;
	return and(
		eq(receipts.householdId, k.haushaltId),
		or(eq(receipts.sichtbarkeit, 'geteilt'), eq(receipts.uploadedBy, k.nutzerId))
	)!;
}

/**
 * Welche Toepfe dieser Mensch sehen darf — dieselbe Form wie bei den Bons.
 *
 * Anders ist nur die Vorgabe beim Anlegen: ein Topf ist von Haus aus 'geteilt' (siehe
 * Kommentar am Schema). Die Bedingung hier kennt diesen Unterschied nicht und soll ihn
 * auch nicht kennen — sie liest nur, was dasteht.
 *
 * Ein Verwalter sieht die privaten Toepfe seiner Mitglieder nicht; der Bon-Scanner gar keine.
 */
export function sichtbareToepfe(k: Zugriffskontext): SQL {
	if (k.rolle === 'bon_scanner') return sql`false`;
	return and(
		eq(budgets.householdId, k.haushaltId),
		or(eq(budgets.sichtbarkeit, 'geteilt'), eq(budgets.eigentuemerId, k.nutzerId))
	)!;
}
