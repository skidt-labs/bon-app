import { describe, it, expect, vi } from 'vitest';
import { vorabLesen } from './vorablesen';
import type { OcrAnbieter, OcrAnbieterErgebnis } from '$lib/server/ocr/anbieter';

const BON = 'Testmarkt Musterstadt\nBUTTER 1,99\nMILCH 1,09\nSUMME 3,08\n06.11.2026 12:00';
const lauf = { engine: 'paddleocr' as const, durationMs: 120, options: {} };
const anbieter = (e: OcrAnbieterErgebnis | (() => Promise<OcrAnbieterErgebnis>)): OcrAnbieter => ({
	name: 'paddleocr',
	lies: vi.fn(typeof e === 'function' ? e : async () => e)
});
const gelesen = (text: string): OcrAnbieterErgebnis => ({
	...lauf,
	status: 'gelesen',
	text,
	zeilen: [{ text: 'BUTTER 1,99', box: [0, 0, 10, 10], confidence: 99, woerter: [] } as never]
});

describe('vorabLesen', () => {
	it('guter Bon: Lesung ohne Gruende, kurze Zeilen', async () => {
		const r = await vorabLesen(Buffer.from('x'), '2026/11/a.webp', { ocr: anbieter(gelesen(BON)), mitBoxen: true });
		expect(r?.gruende).toEqual([]);
		expect(r?.lesung).toMatchObject({ bildPfad: '2026/11/a.webp', text: BON, quelle: 'ocr', lauf });
		expect(r?.lesung.zeilen).toEqual([{ text: 'BUTTER 1,99', box: [0, 0, 10, 10], confidence: 99 }]);
	});
	it('ohne Summe: Grund keine_endsumme', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(gelesen(BON.replace('SUMME', 'ZWISCHEN'))), mitBoxen: false });
		expect(r?.gruende).toContain('keine_endsumme');
	});
	it('ohne Datum: Grund kein_datum', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(gelesen(BON.replace('06.11.2026 12:00', ''))), mitBoxen: false });
		expect(r?.gruende).toEqual(['kein_datum']);
	});
	it('nichts gefunden: kaum_text', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter({ ...lauf, status: 'nichtsGefunden' }), mitBoxen: false });
		expect(r?.gruende).toEqual(['kaum_text']);
		expect(r?.lesung.text).toBe('');
	});
	it('Werkzeug kaputt: null', async () => {
		expect(await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter({ ...lauf, status: 'werkzeugKaputt', grund: 'weg' }), mitBoxen: false })).toBeNull();
	});
	it('Wurf: null', async () => {
		expect(await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(async () => { throw new Error('kaputt'); }), mitBoxen: false })).toBeNull();
	});
	it('Frist abgelaufen: null', async () => {
		const nie = anbieter(() => new Promise(() => {}));
		expect(await vorabLesen(Buffer.from('x'), 'p', { ocr: nie, mitBoxen: false, fristMs: 20 })).toBeNull();
	});
	it('brauchbare PDF-Textebene: quelle pdf-text, Gruende aus dem PDF-Text, Zeilen aus der OCR', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(gelesen('MUELL')), mitBoxen: true, pdfText: BON });
		expect(r?.lesung.quelle).toBe('pdf-text');
		expect(r?.lesung.text).toBe(BON);
		expect(r?.gruende).toEqual([]);
		expect(r?.lesung.zeilen).toHaveLength(1);
	});
	it('PDF-Textebene, OCR scheitert: Lesung bleibt, ohne Zeilen', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(async () => { throw new Error('x'); }), mitBoxen: true, pdfText: BON });
		expect(r?.lesung).toMatchObject({ quelle: 'pdf-text', zeilen: null });
	});
	it('unbrauchbare PDF-Textebene: wie ein Foto', async () => {
		const r = await vorabLesen(Buffer.from('x'), 'p', { ocr: anbieter(gelesen(BON)), mitBoxen: false, pdfText: '   ' });
		expect(r?.lesung.quelle).toBe('ocr');
	});
});
