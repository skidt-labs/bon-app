import { describe, it, expect } from 'vitest';
import { mengenOhneWirkung } from './mengen-ohne-wirkung';
import type { LineType } from '$lib/bons/zeilenarten';

const pos = (rawText: string, quantity: string | null, unitPriceCents: number | null, totalPriceCents: number, lineType: LineType = 'article') => ({
	rawText,
	quantity,
	unitPriceCents,
	totalPriceCents,
	lineType
});

describe('mengenOhneWirkung', () => {
	it('verwirft eine Menge, wenn Einzelpreis und Zeilenbetrag gleich sind', () => {
		const { items } = mengenOhneWirkung([pos('Porree', '5', 269, 269)]);
		expect(items[0]).toMatchObject({ quantity: null, unitPriceCents: 269, totalPriceCents: 269 });
	});

	it('verwirft eine Menge aus dem Artikelnamen vor einer Einheit, wenn sie nicht zum Betrag passt', () => {
		const { items } = mengenOhneWirkung([pos('Mineralwasser 6x1,5l', '6', 150, 299)]);
		expect(items[0]).toMatchObject({ quantity: null, unitPriceCents: null, totalPriceCents: 299 });
	});

	it('verwirft auch „2er“ im Namen, wenn Menge mal Einzelpreis nicht zum Betrag passt', () => {
		const { items } = mengenOhneWirkung([pos('Avocado 2er', '2', 379, 379)]);
		expect(items[0].quantity).toBeNull();
	});

	it('laesst eine echte Menge 2 × 1,09 = 2,18 unveraendert', () => {
		const eingabe = [pos('Joghurt', '2', 109, 218)];
		const { items, warnungen } = mengenOhneWirkung(eingabe);
		expect(items).toEqual(eingabe);
		expect(warnungen).toEqual([]);
	});

	it('laesst eine passende Menge im Namen unveraendert (6x1,5l zu 6 × 0,50 = 3,00)', () => {
		const eingabe = [pos('Mineralwasser 6x1,5l', '6', 50, 300)];
		expect(mengenOhneWirkung(eingabe).items).toEqual(eingabe);
	});

	it('laesst Gewichte, Menge 1 und Zeilen ohne Einzelpreis unveraendert', () => {
		const eingabe = [pos('Bananen', '0.754', 169, 127), pos('Brot', '1', 249, 249), pos('Milch', '2', null, 198)];
		expect(mengenOhneWirkung(eingabe).items).toEqual(eingabe);
	});

	it('laesst Pfand und Rabatt unveraendert', () => {
		const eingabe = [pos('Pfand', '2', 25, 25, 'deposit')];
		expect(mengenOhneWirkung(eingabe).items).toEqual(eingabe);
	});
});
