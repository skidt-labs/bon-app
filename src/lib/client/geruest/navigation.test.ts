import { describe, it, expect } from 'vitest';
import { aktiveSeite, leisteUntenSichtbar, SEITEN, HANDY_ZIELE, seitenFuer, handyZieleFuer } from './navigation';

describe('aktiveSeite', () => {
	it('ordnet jeden Weg der richtigen Seite zu', () => {
		// Die Eingangstuer: am Handy die Kamera, am Schreibtisch der Ueberblick. Die
		// Leiste unten gibt es nur am Handy, also ist „Scannen" hier die richtige Antwort.
		expect(aktiveSeite('/')).toBe('scannen');
		expect(aktiveSeite('/scan')).toBe('scannen');
		expect(aktiveSeite('/dashboard')).toBe('start');
		expect(aktiveSeite('/inbox')).toBe('posteingang');
		expect(aktiveSeite('/receipts')).toBe('bons');
		expect(aktiveSeite('/receipts/3f2a0b7c-1111-2222-3333-444444444444')).toBe('bons');
		expect(aktiveSeite('/reports')).toBe('berichte');
		expect(aktiveSeite('/reports?month=2026-09')).toBe('berichte');
		expect(aktiveSeite('/settings/household')).toBe('einstellungen');
		expect(aktiveSeite('/settings/budgets')).toBe('einstellungen');
	});

	// Auf /auth/* gibt es keinen angemeldeten Nutzer, also auch kein Geruest. Und ein
	// unbekannter Weg darf nicht still als "scannen" durchgehen — null ist die Leerstelle.
	it('kennt keine Seite fuer Anmeldung und Unbekanntes', () => {
		expect(aktiveSeite('/auth/login')).toBeNull();
		expect(aktiveSeite('/auth/callback?code=x')).toBeNull();
		expect(aktiveSeite('/irgendwas')).toBeNull();
		// Die Druckansicht traegt kein Geruest — auf dem Papier haben Leisten nichts verloren.
		expect(aktiveSeite('/reports/druck')).toBeNull();
		expect(aktiveSeite('/reports/druck?monat=2026-09')).toBeNull();
	});
});

describe('leisteUntenSichtbar', () => {
	// Die Pruefansicht hat auf dem Handy ihren eigenen festen Fuss (Summe, Bestaetigen).
	// Eine Leiste darunter deckte ihn ab. Sie bleibt weg, bis Etappe 4 die Ansicht neu baut.
	it('blendet die Leiste auf der Pruefansicht aus, sonst nicht', () => {
		expect(leisteUntenSichtbar('/receipts/3f2a0b7c-1111-2222-3333-444444444444')).toBe(false);
		expect(leisteUntenSichtbar('/receipts')).toBe(true);
		expect(leisteUntenSichtbar('/inbox')).toBe(true);
		expect(leisteUntenSichtbar('/auth/login')).toBe(false);
	});
});

describe('SEITEN', () => {
	it('sind sechs', () => {
		expect(SEITEN.map((s) => s.id)).toEqual([
			'start',
			'scannen',
			'posteingang',
			'bons',
			'berichte',
			'einstellungen'
		]);
	});
});

describe('HANDY_ZIELE', () => {
	// Seit 0.12.0 ersetzen am Handy zwei Knoepfe den einen Scannen-Knopf: Kamera oeffnet
	// direkt die Kamera, Datei direkt die Auswahl (Wunsch der Nutzerin am 06.11.2026:
	// „Jetzt muss ich jedes Mal zwei mal klicken.“). Am Rechner bleibt „Scannen“.
	it('sind Start · Posteingang · Kamera · Datei · Berichte', () => {
		expect(HANDY_ZIELE).toEqual(['start', 'posteingang', 'kamera', 'datei', 'berichte']);
		for (const z of HANDY_ZIELE) {
			if (z === 'kamera' || z === 'datei') continue;
			expect(SEITEN.some((s) => s.id === z)).toBe(true);
		}
	});

	// Die Leiste unten ist ein Raster mit fester Spaltenzahl (LeisteUnten.svelte). Kommt
	// ein Ziel dazu, ohne dass das Raster mitwaechst, rutschen die Knoepfe uebereinander.
	it('hat genau so viele Handy-Ziele, wie das Raster Spalten hat (grid-cols-5)', () => {
		expect(HANDY_ZIELE).toHaveLength(5);
	});
});

describe('Navigation je Rolle (0.16.0)', () => {
	it('Bon-Scanner: nur Scannen und Meine Bons', () => {
		expect(seitenFuer('bon_scanner').map((s) => [s.id, s.titel])).toEqual([
			['scannen', 'Scannen'],
			['bons', 'Meine Bons']
		]);
		expect(handyZieleFuer('bon_scanner')).toEqual(['kamera', 'datei', 'bons']);
	});

	it('alle anderen Rollen: alles wie bisher', () => {
		for (const rolle of ['besitzer', 'verwalter', 'mitglied', null] as const) {
			expect(seitenFuer(rolle)).toEqual(SEITEN);
			expect(handyZieleFuer(rolle)).toEqual(HANDY_ZIELE);
		}
	});
});
