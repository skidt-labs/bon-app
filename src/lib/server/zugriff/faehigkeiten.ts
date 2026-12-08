import type { Rolle } from '$lib/server/haushalt/mitglieder';

/**
 * Was eine Rolle im Haushalt TUN darf (0.16.0, Entwurf 2026-12-04-haushalte, „Rollen“).
 *
 * Benannte Faehigkeiten statt verstreuter `rolle === 'verwalter'`: mit vier Rollen waere
 * jeder Vergleich eine Stelle, an der der Besitzer vergessen wird. Was jemand SIEHT, steht
 * nicht hier, sondern in sichtbar.ts.
 */
export type Faehigkeit =
	| 'bonsPruefen'
	| 'auswertungenSehen'
	| 'privatHochladen'
	| 'geteiltesVerwalten'
	| 'fremdeBonsVerwerfen'
	| 'mitgliederVerwalten'
	| 'leitungVerwalten'
	| 'haushaltEinstellen'
	| 'haushaltLoeschen'
	// R2a (Entwurf 2026-12-07-haushalte-r2a)
	| 'verbinden'
	| 'zuordnen'
	| 'eingangEntscheiden';

const MITARBEIT: Faehigkeit[] = ['bonsPruefen', 'auswertungenSehen', 'privatHochladen', 'zuordnen'];
const VERWALTUNG: Faehigkeit[] = [
	...MITARBEIT,
	'geteiltesVerwalten',
	'fremdeBonsVerwerfen',
	'mitgliederVerwalten',
	'verbinden',
	'eingangEntscheiden'
];

const TABELLE: Record<Rolle, ReadonlySet<Faehigkeit>> = {
	besitzer: new Set([...VERWALTUNG, 'leitungVerwalten', 'haushaltEinstellen', 'haushaltLoeschen']),
	verwalter: new Set(VERWALTUNG),
	mitglied: new Set(MITARBEIT),
	// Der Bon-Scanner laedt nur hoch — Hochladen ist keine Faehigkeit, es steht jeder Rolle zu.
	bon_scanner: new Set()
};

export function darf(k: { rolle: Rolle }, f: Faehigkeit): boolean {
	return TABELLE[k.rolle].has(f);
}

/**
 * Darf diese Rolle jemanden zu `ziel` machen — einladen, ernennen, zurueckstufen auf?
 * Besitzer: jede Rolle. Verwalter: nur Mitglied und Bon-Scanner. Sonst niemand.
 */
export function darfRolleVergeben(k: { rolle: Rolle }, ziel: Rolle): boolean {
	if (darf(k, 'leitungVerwalten')) return true;
	return darf(k, 'mitgliederVerwalten') && (ziel === 'mitglied' || ziel === 'bon_scanner');
}

/** Die Rolle im Kontext reicht fuer diese Aenderung nicht. Seiten machen daraus 403. */
export class KeineBerechtigung extends Error {
	constructor() {
		super('Dazu fehlt dir in diesem Haushalt die Berechtigung.');
		this.name = 'KeineBerechtigung';
	}
}
