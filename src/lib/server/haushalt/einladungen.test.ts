import { describe, it, expect } from 'vitest';
import { istEinloesbar, schutzVerletzt } from './einladungen';

const jetzt = new Date('2026-09-18T10:00:00Z');

describe('istEinloesbar', () => {
	it('nimmt eine frische, unverbrauchte Einladung an', () => {
		expect(istEinloesbar({ laeuftAbAm: new Date('2026-09-25T10:00:00Z'), eingeloestAm: null }, jetzt))
			.toBe('ok');
	});
	it('lehnt eine abgelaufene ab', () => {
		expect(istEinloesbar({ laeuftAbAm: new Date('2026-09-17T10:00:00Z'), eingeloestAm: null }, jetzt))
			.toBe('abgelaufen');
	});
	it('lehnt eine bereits eingeloeste ab', () => {
		expect(istEinloesbar({ laeuftAbAm: new Date('2026-09-25T10:00:00Z'), eingeloestAm: jetzt }, jetzt))
			.toBe('verbraucht');
	});
});

describe('schutzVerletzt', () => {
	const b1 = { userId: 'b1', rolle: 'besitzer' as const };
	const b2 = { userId: 'b2', rolle: 'besitzer' as const };
	const v1 = { userId: 'v1', rolle: 'verwalter' as const };
	const v2 = { userId: 'v2', rolle: 'verwalter' as const };
	const m1 = { userId: 'm1', rolle: 'mitglied' as const };

	it('letzten Besitzer zurueckstufen → letzter-besitzer', () => {
		expect(schutzVerletzt([b1, v1, m1], { userId: 'b1', neueRolle: 'verwalter' })).toBe('letzter-besitzer');
	});
	it('letzten Besitzer entfernen → letzter-besitzer', () => {
		expect(schutzVerletzt([b1, v1], { userId: 'b1', neueRolle: null })).toBe('letzter-besitzer');
	});
	it('einen von zwei Besitzern zurueckstufen → null', () => {
		expect(schutzVerletzt([b1, b2], { userId: 'b1', neueRolle: 'mitglied' })).toBeNull();
	});
	it('Haushalt ohne Besitzer, letzten Verwalter entfernen → letzte-leitung', () => {
		expect(schutzVerletzt([v1, m1], { userId: 'v1', neueRolle: null })).toBe('letzte-leitung');
	});
	it('Haushalt ohne Besitzer, letzten Verwalter zum Mitglied → letzte-leitung', () => {
		expect(schutzVerletzt([v1, m1], { userId: 'v1', neueRolle: 'mitglied' })).toBe('letzte-leitung');
	});
	it('einen von zwei Verwaltern entfernen → null', () => {
		expect(schutzVerletzt([v1, v2], { userId: 'v1', neueRolle: null })).toBeNull();
	});
	it('Verwalter zu Besitzer → null', () => {
		expect(schutzVerletzt([v1, m1], { userId: 'v1', neueRolle: 'besitzer' })).toBeNull();
	});
	it('Mitglied entfernen → immer null, auch ohne jede Leitung', () => {
		expect(schutzVerletzt([b1, m1], { userId: 'm1', neueRolle: null })).toBeNull();
		expect(schutzVerletzt([m1], { userId: 'm1', neueRolle: null })).toBeNull();
	});
	it('wer nicht in der Liste steht, aendert nichts → null', () => {
		expect(schutzVerletzt([b1], { userId: 'x', neueRolle: null })).toBeNull();
	});
});
