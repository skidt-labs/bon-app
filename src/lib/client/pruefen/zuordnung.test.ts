import { describe, it, expect } from 'vitest';
import { mitwandernd, aufteilung, aufteilungsText, markierteZuordnen, zeilenHinweis, speicherHinweis, abgegebenText, rumpfZeilen, type ZuordnungsZeile } from './zuordnung';

/** R2a (Entwurf 2026-12-07-haushalte-r2a, „Zuordnen“): Pruefansicht des Absenders. */
const Z = 'h-zentrale';
const W = 'h-wolfenkamp';
const namen = new Map([
	[Z, 'Zentrale'],
	[W, 'Wolfenkamp']
]);

function zeile(lineNo: number, cents: number, mehr: Partial<ZuordnungsZeile> = {}): ZuordnungsZeile {
	return { lineNo, lineType: 'article', appliesToLine: null, totalPriceCents: cents, fuer: null, zuordnung: null, ...mehr };
}

describe('mitwandernd', () => {
	it('Rabatt folgt seiner Artikelzeile', () => {
		const z = [zeile(1, 229), zeile(2, 119), zeile(3, -20, { lineType: 'discount', appliesToLine: 2 })];
		expect(mitwandernd(z, 2)).toEqual([3]);
		expect(mitwandernd(z, 1)).toEqual([]);
	});

	it('info folgt nie', () => {
		const z = [zeile(1, 229), zeile(2, 0, { lineType: 'info', appliesToLine: 1 })];
		expect(mitwandernd(z, 1)).toEqual([]);
	});
});

describe('aufteilung', () => {
	it('mit zwei Zielen: Vormerkung und Abgeschicktes, mitwandernde Zeilen folgen', () => {
		const z = [
			zeile(1, 229, { fuer: Z }),
			zeile(2, 119, { fuer: W }),
			zeile(3, -20, { lineType: 'discount', appliesToLine: 2 }),
			zeile(4, 672),
			zeile(5, 99, { zuordnung: { zuordnungId: 'z1', zielId: Z, haushalt: 'Zentrale', status: 'offen', angefasst: false } }),
			zeile(6, 0, { lineType: 'info', appliesToLine: 1 })
		];
		expect(aufteilung(z, namen)).toEqual({
			beiUns: 672,
			an: [
				{ haushalt: 'Zentrale', cents: 328 },
				{ haushalt: 'Wolfenkamp', cents: 99 }
			]
		});
	});

	it('abgelehnte und zurückgenommene Zuordnungen zählen wieder bei uns', () => {
		const zur = (status: 'abgelehnt' | 'zurueckgenommen') => ({ zuordnungId: 'z1', zielId: Z, haushalt: 'Zentrale', status, angefasst: false });
		const z = [zeile(1, 229, { zuordnung: zur('abgelehnt') }), zeile(2, 119, { zuordnung: zur('zurueckgenommen') })];
		expect(aufteilung(z, namen)).toEqual({ beiUns: 348, an: [] });
	});

	it('ohne Verbindungen keine Aufteilung', () => {
		const a = aufteilung([zeile(1, 229), zeile(2, 119)], new Map());
		expect(a).toEqual({ beiUns: 348, an: [] });
		expect(aufteilungsText(a)).toBe('');
	});
});

describe('aufteilungsText', () => {
	it('exakt wie im Entwurf', () => {
		expect(aufteilungsText({ beiUns: 2185, an: [{ haushalt: 'Zentrale', cents: 99 }] })).toBe('Bei uns zählen: 21,85 € · an Zentrale: 0,99 €');
	});
});

describe('markierteZuordnen', () => {
	it('setzt „für“ an markierten Artikelzeilen, der eigene Haushalt heisst keine Vormerkung', () => {
		const z = [zeile(1, 229, { markiert: true }), zeile(2, 119, { markiert: true, fuer: W }), zeile(3, -20, { lineType: 'discount', appliesToLine: 2, markiert: true }), zeile(4, 672)];
		const an = markierteZuordnen(z, Z);
		expect(an.map((x) => [x.fuer, x.markiert ?? false])).toEqual([
			[Z, false],
			[Z, false],
			[null, false],
			[null, false]
		]);
		expect(markierteZuordnen(an.map((x) => ({ ...x, markiert: true })), null).map((x) => x.fuer)).toEqual([null, null, null, null]);
	});

	it('abgeschickte Zeilen bleiben, wie sie sind', () => {
		const abgeschickt = { zuordnungId: 'z1', zielId: W, haushalt: 'Wolfenkamp', status: 'angenommen' as const, angefasst: true };
		const z = [zeile(1, 229, { markiert: true, zuordnung: abgeschickt })];
		expect(markierteZuordnen(z, Z)[0].fuer).toBeNull();
	});
});

describe('zeilenHinweis', () => {
	const z = [
		zeile(1, 229, { zuordnung: { zuordnungId: 'z1', zielId: Z, haushalt: 'Zentrale', status: 'offen', angefasst: false } }),
		zeile(2, -20, { lineType: 'discount', appliesToLine: 1, zuordnung: { zuordnungId: 'z1', zielId: Z, haushalt: 'Zentrale', status: 'offen', angefasst: false } }),
		zeile(3, 119, { zuordnung: { zuordnungId: 'z2', zielId: W, haushalt: 'Wolfenkamp', status: 'abgelehnt', angefasst: false } }),
		zeile(4, 99, { fuer: W }),
		zeile(5, -10, { lineType: 'discount', appliesToLine: 4 }),
		zeile(6, 50)
	];
	it('nennt Abgeschicktes, Abgelehntes und Mitwanderndes', () => {
		expect(z.map((x) => zeilenHinweis(x, z, namen))).toEqual([
			'an Zentrale abgeschickt',
			'an Zentrale abgeschickt',
			'von Wolfenkamp abgelehnt',
			null,
			'geht mit Zeile 4 an Wolfenkamp',
			null
		]);
	});
});

describe('speicherHinweis', () => {
	it('sagt, was abgeschickt wurde und was wegfiel', () => {
		expect(
			speicherHinweis({ zuordnung: { abgeschickt: [{ haushalt: 'Zentrale', positionen: 2 }], weggefallen: ['Wolfenkamp'] }, vormerkungenWeg: 3 })
		).toBe('2 Positionen an Zentrale abgeschickt. Wolfenkamp ist nicht mehr verbunden — die Vormerkung ist weggefallen. 3 Vormerkungen sind beim Neuschreiben weggefallen.');
		expect(speicherHinweis({ zuordnung: { abgeschickt: [{ haushalt: 'Zentrale', positionen: 1 }], weggefallen: [] } })).toBe('1 Position an Zentrale abgeschickt.');
		expect(speicherHinweis({ vormerkungenWeg: 1 })).toBe('1 Vormerkung ist beim Neuschreiben weggefallen.');
		expect(speicherHinweis(null)).toBe('');
	});
});

describe('abgegebenText (Bonliste des Absenders)', () => {
	it('davon … an …, mehrere Ziele hintereinander', () => {
		expect(abgegebenText([{ haushalt: 'Zentrale', cents: 99 }])).toBe('davon 0,99 € an Zentrale');
		expect(abgegebenText([{ haushalt: 'Zentrale', cents: 99 }, { haushalt: 'Wolfenkamp', cents: 348 }])).toBe('davon 0,99 € an Zentrale, 3,48 € an Wolfenkamp');
		expect(abgegebenText([])).toBe('');
	});
});

describe('rumpfZeilen (was gesendet wird)', () => {
	it('schickt „für“ mit — und nichts, was nur die Ansicht kennt', () => {
		const z = {
			id: 'i1',
			lineNo: 1,
			rawText: 'Milch',
			lineType: 'article' as const,
			quantity: null,
			unit: null,
			unitPriceCents: null,
			totalPriceCents: 229,
			vatClass: null,
			appliesToLine: null,
			categoryId: null,
			ocrZeile: 3,
			geratenAus: 'MILCH',
			fuer: Z,
			markiert: true,
			zuordnung: null
		};
		expect(rumpfZeilen([z, { ...z, id: null, lineNo: 2, fuer: undefined }])).toEqual([
			{ id: 'i1', lineNo: 1, rawText: 'Milch', lineType: 'article', quantity: null, unit: null, unitPriceCents: null, totalPriceCents: 229, vatClass: null, appliesToLine: null, categoryId: null, fuer: Z },
			{ id: null, lineNo: 2, rawText: 'Milch', lineType: 'article', quantity: null, unit: null, unitPriceCents: null, totalPriceCents: 229, vatClass: null, appliesToLine: null, categoryId: null, fuer: null }
		]);
	});
});
