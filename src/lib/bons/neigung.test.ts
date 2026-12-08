import { describe, it, expect } from 'vitest';
import { neigungAus, geradeMitten } from './neigung';
import { GRAD, gedrehterKasten, gedrehterBon } from './neigung.testhilfe';
import { reihen, bonNeigung, modellText, type Kasten } from './reihen';

const ohneEcken = (k: Kasten[]): Kasten[] => k.map(({ text, box }) => ({ text, box }));
const zusammen = (r: number[][], a: number, b: number) => r.some((z) => z.includes(a) && z.includes(b));

describe('neigungAus', () => {
	it('liest die Neigung eines um 3° gedrehten Bons aus den Oberkanten', () => {
		expect(neigungAus(gedrehterBon(3 * GRAD)) / GRAD).toBeCloseTo(3, 1);
		expect(neigungAus(gedrehterBon(-2 * GRAD)) / GRAD).toBeCloseTo(-2, 1);
	});

	it('ohne Ecken: 0', () => {
		expect(neigungAus(ohneEcken(gedrehterBon(3 * GRAD)))).toBe(0);
	});

	it('weniger als drei brauchbare Kaesten: 0', () => {
		expect(neigungAus(gedrehterBon(3 * GRAD).slice(0, 2))).toBe(0);
	});

	it('ein senkrechter Ausreisser kippt die Neigung nicht', () => {
		const bon = [...gedrehterBon(2 * GRAD), gedrehterKasten('STEMPEL', 300, 50, 200, 30, 80 * GRAD)];
		expect(neigungAus(bon) / GRAD).toBeCloseTo(2, 1);
	});

	it('kurze Kaesten („A“) gehen nicht ein', () => {
		const kurz = Array.from({ length: 10 }, (_, i) => gedrehterKasten('A', 700, 100 + 40 * i, 20, 30, 10 * GRAD));
		expect(neigungAus([...gedrehterBon(1 * GRAD), ...kurz]) / GRAD).toBeCloseTo(1, 1);
	});
});

describe('geradeMitten', () => {
	it('nimmt die Hoehe aus den Ecken, ohne Ecken aus dem Rahmen', () => {
		const [mit] = geradeMitten([gedrehterKasten('BUTTER', 20, 100, 200, 30, 3 * GRAD)], 3 * GRAD);
		expect(mit.h).toBeCloseTo(30, 5);
		expect(mit.mitte).toBeCloseTo(115, 5);
		const [ohne] = geradeMitten([{ text: 'X', box: [0, 10, 50, 20] }], 0);
		expect(ohne).toEqual({ x: 0, mitte: 20, h: 20 });
	});
});

describe('reihen mit Neigung', () => {
	it('haelt Name und Preis eines um 3° schiefen Bons zusammen — ohne Ecken nicht', () => {
		const bon = gedrehterBon(3 * GRAD);
		const mit = reihen(bon);
		expect(mit).toHaveLength(6);
		for (let i = 0; i < 6; i++) expect(zusammen(mit, 2 * i, 2 * i + 1)).toBe(true);

		const ohne = reihen(ohneEcken(bon));
		const getrennt = Array.from({ length: 6 }, (_, i) => !zusammen(ohne, 2 * i, 2 * i + 1)).filter(Boolean).length;
		expect(getrennt).toBeGreaterThan(0);
	});

	// Pruefstand 03.12.2026: der Median der Kastenwinkel trifft die Neigung der Bon-Zeilen
	// nicht immer (198/222). Gesucht wird darum um ihn herum nach dem Winkel mit den meisten
	// vollstaendigen Zeilen (204/222).
	it('findet die Zeilenneigung, wenn die Kastenwinkel 2° daneben liegen', () => {
		const lage = gedrehterBon(3 * GRAD);
		const ecken1 = gedrehterBon(1 * GRAD);
		const bon = lage.map((k, i) => ({ ...k, ecken: ecken1[i].ecken }));
		const r = reihen(bon);
		for (let i = 0; i < 6; i++) expect(zusammen(r, 2 * i, 2 * i + 1)).toBe(true);
		// Der kleinste Schritt vom Median weg, der alle Zeilen vollstaendig macht.
		expect(bonNeigung(bon) / GRAD).toBeGreaterThan(1.2);
		expect(bonNeigung(bon) / GRAD).toBeLessThan(4);
	});

	it('ohne Ecken wird nicht gesucht: Winkel 0', () => {
		expect(bonNeigung(ohneEcken(gedrehterBon(3 * GRAD)))).toBe(0);
	});

	it('gemischt mit und ohne Ecken: kein Kasten geht verloren oder doppelt', () => {
		const bon = gedrehterBon(3 * GRAD).map((k, i) => (i % 2 ? { text: k.text, box: k.box } : k));
		const alle = reihen(bon).flat().sort((a, b) => a - b);
		expect(alle).toEqual(bon.map((_, i) => i));
	});
});

/**
 * Abschlusspruefung 04.12.2026: Waagenartikel — Name allein in einer Zeile, Gewicht und Preis
 * in der Zeile darunter. Die Suche nach „vollstaendigen Zeilen“ fand bei zwei solchen Artikeln
 * auf einem GERADEN Bon einen Winkel von 1,5–3°, bei dem jeder Preis neben dem Artikel
 * darueber stand. Erfundener Bon, Zeilenabstand 40, Kastenhoehe 30, Preise bei x = 1200.
 */
function waagenBon(winkel: number): Kasten[] {
	const zeilen: [string, string | null][] = [
		['BUTTER', '1,09'],
		['MILCH', '2,09'],
		['BROT', null],
		['1,204 kg x 1,49 EUR/kg', '3,79'],
		['KAESE', '4,09'],
		['EIER', '5,09'],
		['TRAUBEN', null],
		['0,512 kg x 3,99 EUR/kg', '2,04'],
		['APFEL', '6,09'],
		['SUMME', '99,99']
	];
	return zeilen.flatMap(([name, preis], i) => [
		gedrehterKasten(name, 20, 100 + 40 * i, name.length > 10 ? 300 : 160, 30, winkel),
		...(preis ? [gedrehterKasten(preis, 1200, 100 + 40 * i, 70, 30, winkel)] : [])
	]);
}

describe('Winkelsuche mit Waagenartikeln', () => {
	it.each([0, 1])('bleibt bei %i° wahrer Neigung beim gemessenen Winkel, kein Zeilenversatz', (grad) => {
		const bon = waagenBon(grad * GRAD);
		expect(Math.abs(bonNeigung(bon) / GRAD - grad)).toBeLessThan(0.5);
		const text = modellText(bon).split('\n');
		expect(text[0]).toBe('BUTTER  1,09');
		expect(text[3]).toBe('1,204 kg x 1,49 EUR/kg  3,79');
		expect(text.at(-1)).toBe('SUMME  99,99');
	});
});
