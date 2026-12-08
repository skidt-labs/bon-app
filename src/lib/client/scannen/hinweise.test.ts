import { describe, it, expect } from 'vitest';
import { istPdfDatei, hinweiseVerteilen } from './hinweise';

describe('istPdfDatei', () => {
	it('am Typ oder an der Endung', () => {
		expect(istPdfDatei({ type: 'application/pdf', name: 'x' })).toBe(true);
		expect(istPdfDatei({ type: '', name: 'E-Bon.PDF' })).toBe(true);
		expect(istPdfDatei({ type: 'image/jpeg', name: 'foto.jpg' })).toBe(false);
	});
});

describe('hinweiseVerteilen', () => {
	const h = [{ id: 'a', gruende: ['keine_endsumme' as const] }];
	it('einzelnes Foto: Karte', () => {
		expect(hinweiseVerteilen(h, { auswahl: 1, sammel: [] })).toEqual({ karte: h[0], sammel: [] });
	});
	it('Mehrfachauswahl: sammeln, keine Karte', () => {
		expect(hinweiseVerteilen(h, { auswahl: 3, sammel: [{ id: 'z', gruende: ['kein_datum'] }] })).toEqual({
			karte: null,
			sammel: [{ id: 'z', gruende: ['kein_datum'] }, h[0]]
		});
	});
	// Abschlusspruefung 0.14.0, Klein 2: ging im selben Durchgang ein aelteres Offline-Foto mit
	// raus, steht es VOR dem gerade aufgenommenen — die Karte gehoert dem juengsten.
	it('mehrere Hinweise bei einem Foto: die Karte gehoert dem juengsten', () => {
		const zwei = [{ id: 'alt', gruende: ['kein_datum' as const] }, { id: 'neu', gruende: ['kaum_text' as const] }];
		expect(hinweiseVerteilen(zwei, { auswahl: 1, sammel: [] }).karte?.id).toBe('neu');
	});
	it('ohne Hinweise: nichts', () => {
		expect(hinweiseVerteilen(undefined, { auswahl: 1, sammel: [] })).toEqual({ karte: null, sammel: [] });
	});
});
