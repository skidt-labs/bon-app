import { describe, it, expect } from 'vitest';
import { darf, darfRolleVergeben, type Faehigkeit } from './faehigkeiten';
import type { Rolle } from '$lib/server/haushalt/mitglieder';

/**
 * Die Rollentabelle aus dem Entwurf (docs/superpowers/specs/2026-12-04-haushalte-design.md,
 * „Rollen“) Zeile fuer Zeile — jede Abweichung ist eine Aenderung an der Spec, nicht am Code.
 */
const ROLLEN: Rolle[] = ['besitzer', 'verwalter', 'mitglied', 'bon_scanner'];
const TABELLE: Record<Faehigkeit, Rolle[]> = {
	bonsPruefen: ['besitzer', 'verwalter', 'mitglied'],
	auswertungenSehen: ['besitzer', 'verwalter', 'mitglied'],
	privatHochladen: ['besitzer', 'verwalter', 'mitglied'],
	geteiltesVerwalten: ['besitzer', 'verwalter'],
	fremdeBonsVerwerfen: ['besitzer', 'verwalter'],
	mitgliederVerwalten: ['besitzer', 'verwalter'],
	leitungVerwalten: ['besitzer'],
	haushaltEinstellen: ['besitzer'],
	haushaltLoeschen: ['besitzer'],
	// R2a (Entwurf 2026-12-07-haushalte-r2a)
	verbinden: ['besitzer', 'verwalter'],
	zuordnen: ['besitzer', 'verwalter', 'mitglied'],
	eingangEntscheiden: ['besitzer', 'verwalter']
};

describe('darf', () => {
	const paare = Object.entries(TABELLE).flatMap(([f, erlaubt]) => ROLLEN.map((r) => [f as Faehigkeit, r, erlaubt.includes(r)] as const));
	it('deckt alle 48 Paare ab', () => expect(paare).toHaveLength(48));
	it.each(paare)('%s fuer %s → %s', (f, rolle, erwartet) => {
		expect(darf({ rolle }, f)).toBe(erwartet);
	});
});

describe('darfRolleVergeben', () => {
	const ERLAUBT: Record<Rolle, Rolle[]> = {
		besitzer: ['besitzer', 'verwalter', 'mitglied', 'bon_scanner'],
		verwalter: ['mitglied', 'bon_scanner'],
		mitglied: [],
		bon_scanner: []
	};
	const paare = ROLLEN.flatMap((wer) => ROLLEN.map((ziel) => [wer, ziel, ERLAUBT[wer].includes(ziel)] as const));
	it.each(paare)('%s vergibt %s → %s', (wer, ziel, erwartet) => {
		expect(darfRolleVergeben({ rolle: wer }, ziel)).toBe(erwartet);
	});
});
