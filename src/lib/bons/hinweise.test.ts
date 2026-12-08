import { describe, it, expect } from 'vitest';
import { gruendeAus, grundTexte } from './hinweise';

const q = (teil: Partial<{ brauchbar: boolean; hatSummenzeile: boolean; hatDatum: boolean }>) => ({
	brauchbar: true,
	hatSummenzeile: true,
	hatDatum: true,
	anzahlBetraege: 5,
	groessterBetragMehrfach: true,
	ueberhangGroessterBetrag: 1,
	...teil
});

describe('gruendeAus', () => {
	it('alles da: keine Gruende', () => expect(gruendeAus(q({}))).toEqual([]));
	it('unbrauchbar: nur kaum_text', () => expect(gruendeAus(q({ brauchbar: false, hatSummenzeile: false, hatDatum: false }))).toEqual(['kaum_text']));
	it('ohne Summenzeile', () => expect(gruendeAus(q({ hatSummenzeile: false }))).toEqual(['keine_endsumme']));
	it('ohne Datum', () => expect(gruendeAus(q({ hatDatum: false }))).toEqual(['kein_datum']));
	it('beides', () => expect(gruendeAus(q({ hatSummenzeile: false, hatDatum: false }))).toEqual(['keine_endsumme', 'kein_datum']));
});

describe('grundTexte', () => {
	it('ein Grund', () => expect(grundTexte(['keine_endsumme'])).toBe('Endsumme nicht gefunden'));
	it('zwei Gruende', () => expect(grundTexte(['keine_endsumme', 'kein_datum'])).toBe('Endsumme nicht gefunden und kein Datum gefunden'));
	it('kaum Text', () => expect(grundTexte(['kaum_text'])).toBe('Kaum Text lesbar'));
	it('leer', () => expect(grundTexte([])).toBe(''));
});
