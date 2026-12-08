import { and, eq } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { receipts, zuordnungen } from '$lib/server/db/schema';

type Tx = Pick<typeof Db, 'select' | 'delete'>;

/**
 * R2a (Entwurf 2026-12-07-haushalte-r2a): ein Ziel-Bon ist ein Bon, der aus Positionen eines
 * verbundenen Haushalts entstanden ist — ohne Foto, `zuordnung_id` gesetzt. Privat stellen und
 * Verwerfen sind fuer ihn gesperrt; ablehnen geht nur ueber den Eingang.
 */
export function istZielBon(bon: { zuordnungId: string | null }): boolean {
	return bon.zuordnungId !== null;
}

/**
 * Den Ziel-Bon einer Zuordnung loeschen, samt Zeilen (Cascade). Fuer Trennen, Ablehnen,
 * Zuruecknehmen und das Zurueckziehen beim Verwerfen des Quell-Bons. Der Aufrufer haelt die
 * Zuordnungszeile per FOR UPDATE und setzt ihren Status selbst.
 *
 * Liegt hier statt in eingang.ts (Plan Task 5): Trennen (Task 3) braucht es zuerst.
 */
export async function zielBonEntfernen(tx: Tx, zuordnungId: string): Promise<void> {
	const [z] = await tx.select({ ziel: zuordnungen.zielReceiptId }).from(zuordnungen).where(eq(zuordnungen.id, zuordnungId));
	if (!z?.ziel) return;
	await tx.delete(receipts).where(and(eq(receipts.id, z.ziel), eq(receipts.zuordnungId, zuordnungId)));
}
