import { describe, it, expect } from 'vitest';
import { eingangsZeile } from './eingang';

/** R2a (Entwurf „Eingang“): die Zeile, die das Ziel im Posteingang sieht. */
describe('eingangsZeile', () => {
	const e = {
		vonHaushalt: 'Haushalt Beispiel',
		vonPerson: 'Erika',
		geschaeft: 'Musterladen',
		datum: new Date('2026-12-05T10:00:00Z'),
		positionen: 2,
		cents: 348
	};

	it('nennt Haushalt, Person, Geschäft, Tag, Positionen und Betrag', () => {
		expect(eingangsZeile(e)).toBe('Von Haushalt Beispiel (Erika) · Musterladen · 05.12. · 2 Positionen · 3,48 €');
	});

	it('Tag nach deutscher Zeit, eine Position in der Einzahl', () => {
		expect(eingangsZeile({ ...e, datum: new Date('2026-12-04T23:30:00Z'), positionen: 1 })).toBe(
			'Von Haushalt Beispiel (Erika) · Musterladen · 05.12. · 1 Position · 3,48 €'
		);
	});

	it('lässt Fehlendes weg statt „null“ zu schreiben', () => {
		expect(eingangsZeile({ ...e, vonPerson: null, geschaeft: null, datum: null })).toBe('Von Haushalt Beispiel · 2 Positionen · 3,48 €');
	});
});
