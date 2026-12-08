import { describe, it, expect } from 'vitest';
import { vergleiche, messBericht, type Wahrheit, type BonMessung } from './vergleich';
import type { LineType } from '$lib/bons/zeilenarten';

type Z = Wahrheit['items'][number];
const z = (rawText: string, totalPriceCents: number, lineType: LineType = 'article', quantity: string | null = null, categoryId: string | null = 'kat-a'): Z => ({
	rawText,
	totalPriceCents,
	lineType,
	quantity,
	categoryId
});
const mit = (zeile: Z, confidence: number | null = null) => ({ ...zeile, confidence });

const wahr: Wahrheit = {
	totalGrossCents: 548,
	purchasedAt: new Date('2026-12-07T09:15:00Z'),
	merchantNameRaw: 'Musterladen',
	items: [z('Vollkornbrot', 349), z('Apfelsaft', 199)]
};
const ergebnisAus = (w: Wahrheit, items = w.items.map((i) => mit(i))) => ({ ...w, items });

describe('vergleiche', () => {
	it('gleicher Bon → alles gleich', () => {
		const v = vergleiche(ergebnisAus(wahr), wahr);
		expect(v).toEqual({
			kopfGleich: true,
			summeGleich: true,
			tagGleich: true,
			haendlerGleich: true,
			geldGleich: true,
			zeilen: { gleich: 2, preisFalsch: 0, mengeFalsch: 0, fehlt: 0, zuViel: 0 },
			kategorieAbweichend: { gleicherHaendler: 0, andererHaendler: 0 }
		});
	});

	it('Tippfehler im Text bei gleichem Betrag → geldGleich true', () => {
		const v = vergleiche(ergebnisAus(wahr, [mit(z('Vollkornbrod', 349)), mit(z('Apfelsaft', 199))]), wahr);
		expect(v.geldGleich).toBe(true);
		expect(v.zeilen).toEqual({ gleich: 1, preisFalsch: 0, mengeFalsch: 0, fehlt: 1, zuViel: 1 });
	});

	it('9×0,50=4,50 statt 2,99 → geldGleich false, mengeFalsch 1', () => {
		const w: Wahrheit = { ...wahr, totalGrossCents: 299, items: [z('Mineralwasser 9X0,5L', 299, 'article', '1')] };
		const v = vergleiche(ergebnisAus(w, [mit(z('Mineralwasser 9X0,5L', 450, 'article', '9'))]), w);
		expect(v.geldGleich).toBe(false);
		expect(v.zeilen.mengeFalsch).toBe(1);
		expect(v.zeilen.preisFalsch).toBe(1);
	});

	it('anderer Tag → kopfGleich false', () => {
		const v = vergleiche({ ...ergebnisAus(wahr), purchasedAt: new Date('2026-12-08T09:15:00Z') }, wahr);
		expect(v.kopfGleich).toBe(false);
		expect(v.summeGleich).toBe(true);
		expect(v.tagGleich).toBe(false);
		expect(v.haendlerGleich).toBe(true);
		const bericht = messBericht([{ brauchbar: true, problems: [], auto: { ok: false, grund: 'kategorie' }, vergleich: v, sekunden: 1 }]);
		expect(bericht.tagFalsch).toBe(1);
		expect(bericht.haendlerFalsch).toBe(0);
	});

	it('Tag nach Ortszeit: 23:30 UTC am 06.12. ist in Berlin schon der 07.12.', () => {
		const w = { ...wahr, purchasedAt: new Date('2026-12-07T00:30:00+01:00') };
		const v = vergleiche({ ...ergebnisAus(w), purchasedAt: new Date('2026-12-06T23:45:00Z') }, w);
		expect(v.kopfGleich).toBe(true);
	});

	it('Händler nur anders geschrieben → kopfGleich true; anderer Händler → false', () => {
		expect(vergleiche({ ...ergebnisAus(wahr), merchantNameRaw: 'MUSTERLADEN.' }, wahr).kopfGleich).toBe(true);
		expect(vergleiche({ ...ergebnisAus(wahr), merchantNameRaw: 'Beispielmarkt' }, wahr).kopfGleich).toBe(false);
	});

	it('Kategorie-Abweichung 60 und 100 getrennt gezählt; llm (ohne Konfidenz) zählt nicht', () => {
		const w: Wahrheit = { ...wahr, items: [z('Brot', 100), z('Milch', 100), z('Käse', 100), z('Wurst', 100)], totalGrossCents: 400 };
		const v = vergleiche(
			ergebnisAus(w, [
				mit(z('Brot', 100, 'article', null, 'kat-x'), 100),
				mit(z('Milch', 100, 'article', null, 'kat-x'), 60),
				mit(z('Käse', 100, 'article', null, 'kat-x'), 60),
				mit(z('Wurst', 100, 'article', null, 'kat-x'), null)
			]),
			w
		);
		expect(v.kategorieAbweichend).toEqual({ gleicherHaendler: 1, andererHaendler: 2 });
	});
});

describe('messBericht', () => {
	const alleZahlen = (wert: unknown): boolean =>
		typeof wert === 'number' || (wert !== null && typeof wert === 'object' && Object.values(wert).every(alleZahlen));

	it('enthält nach JSON.stringify keine Zeichenkette außer Schlüsseln', () => {
		const v1 = vergleiche(ergebnisAus(wahr), wahr);
		const v2 = vergleiche({ ...ergebnisAus(wahr), totalGrossCents: 999 }, wahr);
		const messungen: BonMessung[] = [
			{ brauchbar: true, problems: [], auto: { ok: true }, vergleich: v1, sekunden: 2 },
			{ brauchbar: true, problems: ['sum_mismatch', 'Preis von 3,79 auf 1,99 korrigiert'], auto: { ok: false, grund: 'gruende' }, vergleich: v2, sekunden: 4 },
			{ brauchbar: false, sekunden: 0 }
		];
		const bericht = messBericht(messungen);
		const wieder = JSON.parse(JSON.stringify(bericht));
		expect(alleZahlen(wieder)).toBe(true);
		expect(bericht.bons).toBe(3);
		expect(bericht.vorpruefungBestanden).toBe(2);
		expect(bericht.allePruefungen).toBe(1);
		expect(bericht.autoBestaetigbar).toBe(1);
		expect(bericht.falschDurchgewunken).toBe(0);
		expect(bericht.summeGetroffen).toBe(1);
		expect(bericht.kopfFalsch).toBe(1);
		expect(bericht.gruende).toEqual({ sum_mismatch: 1, warnung: 1 });
		expect(bericht.autoGruende.gruende).toBe(1);
		expect(bericht.sekundenJeBon).toBe(2);
	});

	it('falsch durchgewunken: automatisch bestätigbar, aber Geld weicht ab', () => {
		const v = vergleiche(ergebnisAus(wahr, [mit(z('Vollkornbrot', 349)), mit(z('Apfelsaft', 299))]), wahr);
		const bericht = messBericht([{ brauchbar: true, problems: [], auto: { ok: true }, vergleich: v, sekunden: 1 }]);
		expect(bericht.falschDurchgewunken).toBe(1);
	});

	it('zählt Bons, die nur an den Kategorien hängen, aber falsch sind', () => {
		const v = vergleiche(ergebnisAus(wahr, [mit(z('Vollkornbrot', 349)), mit(z('Apfelsaft', 299))]), wahr);
		const bericht = messBericht([{ brauchbar: true, problems: [], auto: { ok: false, grund: 'kategorie' }, vergleich: v, sekunden: 1 }]);
		expect(bericht.falschDurchgewunken).toBe(0);
		expect(bericht.pruefungenOkAberFalsch).toBe(1);
	});

	it('pruefungenOkAberFalsch zählt nicht, was Regel B ohnehin aus anderem Grund aufhält', () => {
		const v = vergleiche({ ...ergebnisAus(wahr), merchantNameRaw: 'Beispielmarkt' }, wahr);
		const bericht = messBericht([{ brauchbar: true, problems: [], auto: { ok: false, grund: 'haendler' }, vergleich: v, sekunden: 1 }]);
		expect(bericht.pruefungenOkAberFalsch).toBe(0);
	});

	it('Kategorie-Abweichung nur bei automatisch bestätigbaren Bons', () => {
		const v = vergleiche(ergebnisAus(wahr, [mit(z('Vollkornbrot', 349, 'article', null, 'kat-x'), 100), mit(z('Apfelsaft', 199))]), wahr);
		const nein = messBericht([{ brauchbar: true, problems: ['x_y'], auto: { ok: false, grund: 'gruende' }, vergleich: v, sekunden: 1 }]);
		expect(nein.kategorieAbweichend100).toBe(0);
		const ja = messBericht([{ brauchbar: true, problems: [], auto: { ok: true }, vergleich: v, sekunden: 1 }]);
		expect(ja.kategorieAbweichend100).toBe(1);
	});

	it('Modellfehler wird als Grund gezählt, ohne Vergleich', () => {
		const bericht = messBericht([{ brauchbar: true, modellFehler: true, sekunden: 3 }]);
		expect(bericht.gruende).toEqual({ modell_fehler: 1 });
		expect(bericht.allePruefungen).toBe(0);
	});
});
