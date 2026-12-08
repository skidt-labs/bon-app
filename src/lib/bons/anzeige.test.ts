import { describe, it, expect } from 'vitest';
import { statusText, quelleText, tagesgruppen, filterLink, formatWann, vonReserveGelesen, wartetAufLesen, leseKnopf, anzahlBons } from './anzeige';

describe('statusText und quelleText', () => {
	it('uebersetzen jeden Wert und lassen Unbekanntes sichtbar', () => {
		expect(statusText('review')).toBe('Prüfen');
		expect(statusText('eingang')).toBe('Wartet auf Annahme');
		expect(statusText('failed')).toBe('Fehlgeschlagen');
		expect(statusText('extracting')).toBe('Wird gelesen');
		expect(statusText('pending')).toBe('Wartet');
		expect(statusText('confirmed')).toBe('Bestätigt');
		// Ein kuenftiger, hier unbekannter Wert verschwindet nicht stumm.
		expect(statusText('irgendwas')).toBe('irgendwas');
		expect(quelleText('camera')).toBe('Handy');
		expect(quelleText('upload')).toBe('Hochladen');
		expect(quelleText('matrix')).toBe('Bot');
		expect(quelleText('email')).toBe('E-Mail');
	});
});

describe('tagesgruppen', () => {
	// Feste Daten, kein "heute"/"gestern": die Liste wird serverseitig gerendert und
	// veraltete nach Mitternacht, ohne dass die Seite neu laedt (Begruendung aus dem
	// bisherigen Posteingang, hier uebernommen). Gruppiert wird nach Berliner Kalendertag.
	it('gruppiert nach Berliner Kalendertag, Kaufzeit vor Eingang', () => {
		const bons = [
			{ id: 'a', purchasedAt: new Date('2026-09-16T22:30:00Z'), createdAt: new Date('2026-09-17T05:00:00Z') }, // 17.09. 00:30 Berlin
			{ id: 'b', purchasedAt: new Date('2026-09-16T15:00:00Z'), createdAt: new Date('2026-09-16T15:05:00Z') }, // 16.09.
			{ id: 'c', purchasedAt: null, createdAt: new Date('2026-09-16T09:00:00Z') } // 16.09., nach Eingang
		];
		const g = tagesgruppen(bons);
		expect(g).toHaveLength(2);
		expect(g[0].tag).toContain('17.09.2026');
		expect(g[1].tag).toContain('16.09.2026');
		expect(g[1].bons.map((b) => b.id)).toEqual(['b', 'c']);
	});

	it('ist ohne Bons leer', () => {
		expect(tagesgruppen([])).toEqual([]);
	});
});

describe('filterLink', () => {
	it('aendert einen Wert und behaelt die anderen', () => {
		const aktuell = new URLSearchParams('status=alle&monat=2026-09&suche=milch');
		expect(filterLink(aktuell, { status: 'bestaetigt' })).toBe('?status=bestaetigt&monat=2026-09&suche=milch');
	});
	it('entfernt einen Wert mit null', () => {
		const aktuell = new URLSearchParams('status=alle&monat=2026-09');
		expect(filterLink(aktuell, { monat: null })).toBe('?status=alle');
	});
	it('ergibt ohne Werte einen leeren Link', () => {
		expect(filterLink(new URLSearchParams('monat=2026-09'), { monat: null })).toBe('?');
	});
});

describe('formatWann', () => {
	it('zeigt Datum und Uhrzeit deutsch in Berliner Zeit, leer fuer null', () => {
		expect(formatWann(null)).toBe('');
		expect(formatWann(new Date('2026-09-16T15:42:00Z'))).toMatch(/16\.09\.2026, 17:42/);
	});
});

// Cloud-Reserve (Entwurf 2026-10-01): der Vermerk nur bei einem GELESENEN Bon, den die Reserve
// gelesen hat — ein gescheiterter oder wartender Bon wurde von niemandem gelesen.
describe('vonReserveGelesen', () => {
	const lauf = (kiRolle: string | null, error: string | null = null) => ({ kiRolle, error });
	it('gilt fuer gelesene Bons der Reserve', () => {
		expect(vonReserveGelesen('review', lauf('reserve'))).toBe(true);
		expect(vonReserveGelesen('confirmed', lauf('reserve'))).toBe(true);
	});
	it('gilt nicht fuer gescheiterte, wartende und vom Mac gelesene Bons', () => {
		expect(vonReserveGelesen('failed', lauf('reserve'))).toBe(false);
		expect(vonReserveGelesen('pending', lauf('reserve'))).toBe(false);
		expect(vonReserveGelesen('review', lauf('haupt'))).toBe(false);
		expect(vonReserveGelesen('review', lauf(null))).toBe(false);
		expect(vonReserveGelesen('review', undefined)).toBe(false);
	});
	// Abschlusspruefung 02.10.: ein gescheiterter Lauf, danach von Hand eingetragen (review) —
	// die Zahlen tippte ein Mensch, gelesen hat die Reserve nichts.
	it('gilt nicht, wenn der juengste Lauf gescheitert ist', () => {
		expect(vonReserveGelesen('review', lauf('reserve', 'Antwort passt nicht zum Schema'))).toBe(false);
		expect(vonReserveGelesen('confirmed', lauf('reserve', 'x'))).toBe(false);
	});
});

describe('wartetAufLesen', () => {
	// 2.6: gilt fuer beide Wartezustaende, egal woher (Hochladen, Papierkorb, Bild bearbeiten).
	it('gilt fuer wartend und im Lesen', () => {
		expect(wartetAufLesen('pending')).toBe(true);
		expect(wartetAufLesen('extracting')).toBe(true);
	});
	it('gilt fuer nichts sonst', () => {
		for (const s of ['review', 'confirmed', 'failed', 'doppelt', 'verworfen']) expect(wartetAufLesen(s)).toBe(false);
	});
});

describe('leseKnopf', () => {
	it('bietet beim fehlgeschlagenen Bon ohne Kein-Bon-Hinweis „Erneut lesen“', () => {
		expect(leseKnopf('failed', null)).toBe('erneut');
	});
	// 2.12: mit Hinweis scheiterte „Erneut lesen“ sicher wieder an derselben Vorpruefung.
	it('bietet mit Kein-Bon-Hinweis „Doch ein Bon“ statt „Erneut lesen“', () => {
		expect(leseKnopf('failed', 'kein_bon_ohne_preise')).toBe('dochEinBon');
		expect(leseKnopf('failed', 'kein_bon_kartenbeleg')).toBe('dochEinBon');
	});
	it('bietet bei kaum Text keins von beiden — dann bleibt Eintragen von Hand', () => {
		expect(leseKnopf('failed', 'kein_bon_leer')).toBeNull();
	});
	it('bietet ausserhalb von „fehlgeschlagen“ nichts', () => {
		expect(leseKnopf('review', null)).toBeNull();
		expect(leseKnopf('review', 'kein_bon_ohne_preise')).toBeNull();
	});
});

describe('anzahlBons', () => {
	// 2.4: Haushalt „1 Bons".
	it('sagt „1 Bon“ in der Einzahl', () => {
		expect(anzahlBons(1)).toBe('1 Bon');
		expect(anzahlBons(0)).toBe('0 Bons');
		expect(anzahlBons(12)).toBe('12 Bons');
	});
});
