import { describe, it, expect } from 'vitest';
import { paareAus, reihenProbe, modellVergleich, type Position } from './pruefstand';
import { GRAD, gedrehterBon } from '$lib/bons/neigung.testhilfe';

/** Die Artikel des erfundenen Bons aus neigung.testhilfe: Name i, Preis „i+1,09“. */
const ARTIKEL = ['BUTTER', 'MILCH 1,5%', 'BROT', 'KAESE', 'EIER', 'APFEL'].map((rawText, i) => ({
	rawText,
	totalPriceCents: (i + 1) * 100 + 9
}));

describe('paareAus', () => {
	it('findet je Artikel Namens- und Preiskasten', () => {
		expect(paareAus(gedrehterBon(3 * GRAD), ARTIKEL)).toEqual(ARTIKEL.map((_, i) => ({ n: 2 * i, p: 2 * i + 1 })));
	});

	it('ueberspringt Artikel ohne Namen, ohne Preiskasten und mit Preis im Namenskasten', () => {
		const bon = [
			{ text: 'BUTTER 1,99', box: [0, 0, 200, 30] as [number, number, number, number] },
			{ text: 'MILCH', box: [0, 40, 200, 30] as [number, number, number, number] }
		];
		expect(
			paareAus(bon, [
				{ rawText: 'BUTTER', totalPriceCents: 199 },
				{ rawText: 'MILCH', totalPriceCents: 109 },
				{ rawText: 'ZUCKER', totalPriceCents: 89 }
			])
		).toEqual([]);
	});

	it('liest einen Preis mit angeklebtem Steuerkennzeichen', () => {
		const bon = [
			{ text: 'BUTTER', box: [0, 0, 200, 30] as [number, number, number, number] },
			{ text: '1,99A', box: [400, 0, 60, 30] as [number, number, number, number] }
		];
		expect(paareAus(bon, [{ rawText: 'BUTTER', totalPriceCents: 199 }])).toEqual([{ n: 0, p: 1 }]);
	});
});

describe('reihenProbe', () => {
	it('zaehlt vorher getrennte Paare eines 4°-Bons, nachher alle zusammen, keine Verschlechterung', () => {
		const z = reihenProbe([{ kaesten: gedrehterBon(4 * GRAD), artikel: ARTIKEL }]);
		expect(z.bons).toBe(1);
		expect(z.paare).toBe(6);
		expect(z.zusammenVorher).toBeLessThan(6);
		expect(z.zusammenNachher).toBe(6);
		expect(z.verschlechtert).toBe(0);
		expect(z.neigungJeBon).toEqual({ '3–5°': 1 });
	});

	it('ein gerader Bon bleibt gleich', () => {
		const z = reihenProbe([{ kaesten: gedrehterBon(0), artikel: ARTIKEL }]);
		expect([z.zusammenVorher, z.zusammenNachher, z.verschlechtert]).toEqual([6, 6, 0]);
	});
});

describe('modellVergleich', () => {
	const pos = (rawText: string, totalPriceCents: number, lineType: Position['lineType'] = 'article'): Position => ({ rawText, totalPriceCents, lineType });

	it('zaehlt falsche Preise, vergessene und erfundene Positionen', () => {
		const bestaetigt = [pos('BUTTER', 199), pos('MILCH 1,5%', 109), pos('BROT', 249)];
		const modell = [pos('BUTTER', 199), pos('MILCH 1,5%', 129), pos('ZUCKERWATTE', 99)];
		expect(modellVergleich(modell, bestaetigt)).toEqual({ paare: 2, preisFalsch: 1, vergessen: 1, erfunden: 1 });
	});

	it('paart einen leicht anders gelesenen Namen', () => {
		expect(modellVergleich([pos('BUTTFR MILDGES.', 199)], [pos('BUTTER MILDGES.', 199)])).toEqual({ paare: 1, preisFalsch: 0, vergessen: 0, erfunden: 0 });
	});

	it('zaehlt nur Geldzeilen', () => {
		expect(modellVergleich([pos('KASSE 3', 0, 'info')], [pos('PUNKTE', 0, 'loyalty')])).toEqual({ paare: 0, preisFalsch: 0, vergessen: 0, erfunden: 0 });
	});
});
