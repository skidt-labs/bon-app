import type { SessionUser } from '$lib/server/auth/session';
import type { Rolle } from '$lib/server/haushalt/mitglieder';
import { darf } from './faehigkeiten';

export type Zugriffskontext = { haushaltId: string; nutzerId: string; rolle: Rolle };

export function kontextAus(user: SessionUser): Zugriffskontext {
	return { haushaltId: user.householdId, nutzerId: user.id, rolle: user.rolle };
}

/**
 * Darf dieser Mensch diesen Bon in den Papierkorb legen, zurueckholen oder endgueltig
 * loeschen? Wer ihn hochgeladen hat, und Besitzer/Verwalter (Entscheidung 27.09.2026, Rollen 0.16.0). Sehen
 * allein genuegt nicht: ein geteilter Bon ist fuer alle im Haushalt sichtbar, gehoert aber
 * nicht allen.
 */
export function darfBonVerwerfen(k: Zugriffskontext, uploadedBy: string): boolean {
	return uploadedBy === k.nutzerId || darf(k, 'fremdeBonsVerwerfen');
}

/** Macht ueber das GETEILTE. Sagt nichts darueber, was jemand sieht. */
export function darfGeteiltesVerwalten(k: Zugriffskontext): boolean {
	return darf(k, 'geteiltesVerwalten');
}

/**
 * Darf dieser Mensch diesen Topf aendern?
 *
 * Die Regel ist feiner als "nur der Verwalter": ein PRIVATER Topf gehoert seinem
 * Eigentuemer, und dort hat die Rolle nichts zu suchen — ein Mitglied muss seine eigenen
 * Toepfe verwalten koennen, sonst waeren private Budgets nur zum Anschauen da. Nur beim
 * GETEILTEN Topf greift die Rolle.
 *
 * Dass ueberhaupt nur der Eigentuemer einen privaten Topf in die Hand bekommt, sichert
 * schon `sichtbareToepfe` — wer ihn nicht sieht, kann ihn nicht laden. Diese Funktion
 * entscheidet die zweite Frage: was jemand damit TUN darf.
 */
export function darfTopfAendern(
	k: Zugriffskontext,
	topf: { sichtbarkeit: 'geteilt' | 'privat' }
): boolean {
	return topf.sichtbarkeit === 'privat' ? true : darfGeteiltesVerwalten(k);
}
