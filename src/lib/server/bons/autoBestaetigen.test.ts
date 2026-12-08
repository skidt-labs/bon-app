import { describe, it, expect } from 'vitest';
import { autoBestaetigbar, type AutoBon, type AutoZeile } from './autoBestaetigen';

const sauber: AutoBon = {
	reasons: [],
	vermutetesOriginalId: null,
	totalGrossCents: 449,
	purchasedAt: new Date('2026-12-07T09:15:00Z'),
	merchantNameRaw: 'Musterladen',
	privatGewuenscht: false,
	haendlerBekannt: true,
	haushaltAn: true
};
const artikel = (categorySource: AutoZeile['categorySource'] = 'rule', categoryId: string | null = 'kat-1', confidence: number | null = 100): AutoZeile => ({
	lineType: 'article',
	categorySource,
	categoryId,
	confidence
});

describe('autoBestaetigbar', () => {
	it('sauberer Bon mit zwei rule-Artikeln → ok', () => {
		expect(autoBestaetigbar(sauber, [artikel(), artikel('rule', 'kat-2')])).toEqual({ ok: true });
	});

	it('Regel nur von einem ANDEREN Händler (Konfidenz 60) → kategorie, bis die Stufe gemessen ist', () => {
		expect(autoBestaetigbar(sauber, [artikel(), artikel('rule', 'kat-2', 60)])).toEqual({ ok: false, grund: 'kategorie' });
	});

	it('reasons null zählt wie leer', () => {
		expect(autoBestaetigbar({ ...sauber, reasons: null }, [artikel()])).toEqual({ ok: true });
	});

	it('haushaltAn: false → aus', () => {
		expect(autoBestaetigbar({ ...sauber, haushaltAn: false }, [artikel()])).toEqual({ ok: false, grund: 'aus' });
	});

	it('Gründe nicht leer → gruende', () => {
		expect(autoBestaetigbar({ ...sauber, reasons: ['sum_mismatch'] }, [artikel()])).toEqual({ ok: false, grund: 'gruende' });
	});

	it('Doppel → doppel', () => {
		expect(autoBestaetigbar({ ...sauber, vermutetesOriginalId: 'bon-0' }, [artikel()])).toEqual({ ok: false, grund: 'doppel' });
	});

	it('Endsumme null → kopf', () => {
		expect(autoBestaetigbar({ ...sauber, totalGrossCents: null }, [artikel()])).toEqual({ ok: false, grund: 'kopf' });
	});

	it('Kaufzeit oder Händler fehlt → kopf', () => {
		expect(autoBestaetigbar({ ...sauber, purchasedAt: null }, [artikel()])).toEqual({ ok: false, grund: 'kopf' });
		expect(autoBestaetigbar({ ...sauber, merchantNameRaw: '  ' }, [artikel()])).toEqual({ ok: false, grund: 'kopf' });
	});

	it('unbekannter Händler → haendler (ein verlesener Name würde ein neuer Händler)', () => {
		expect(autoBestaetigbar({ ...sauber, haendlerBekannt: false }, [artikel()])).toEqual({ ok: false, grund: 'haendler' });
	});

	it('privatGewuenscht → privat', () => {
		expect(autoBestaetigbar({ ...sauber, privatGewuenscht: true }, [artikel()])).toEqual({ ok: false, grund: 'privat' });
	});

	it('nur Pfand- und Info-Zeilen → keine_artikel', () => {
		const zeilen: AutoZeile[] = [
			{ lineType: 'deposit', categorySource: 'rule', categoryId: 'kat-pfand', confidence: null },
			{ lineType: 'info', categorySource: 'none', categoryId: null, confidence: null }
		];
		expect(autoBestaetigbar(sauber, zeilen)).toEqual({ ok: false, grund: 'keine_artikel' });
		expect(autoBestaetigbar(sauber, [])).toEqual({ ok: false, grund: 'keine_artikel' });
	});

	it('rule ohne categoryId → kategorie', () => {
		expect(autoBestaetigbar(sauber, [artikel(), artikel('rule', null)])).toEqual({ ok: false, grund: 'kategorie' });
	});

	it('llm → kategorie', () => {
		expect(autoBestaetigbar(sauber, [artikel(), artikel('llm', 'kat-3')])).toEqual({ ok: false, grund: 'kategorie' });
	});

	it('Pfand/Rabatt/Info mit none neben rule-Artikel → ok', () => {
		const zeilen: AutoZeile[] = [
			artikel(),
			{ lineType: 'deposit', categorySource: 'none', categoryId: null, confidence: null },
			{ lineType: 'discount', categorySource: 'none', categoryId: null, confidence: null },
			{ lineType: 'info', categorySource: 'none', categoryId: null, confidence: null }
		];
		expect(autoBestaetigbar(sauber, zeilen)).toEqual({ ok: true });
	});
});
