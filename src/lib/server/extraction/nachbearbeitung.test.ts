import { describe, it, expect } from 'vitest';
import { nachbearbeiten } from './nachbearbeitung';
import { checkPlausibility } from '$lib/server/validation/plausibility';
import type { ExtractedReceipt, ExtractedItem } from './schema';
import type { OcrZeileKurz } from '$lib/server/ocr/anbieter';

const now = new Date('2026-12-08T12:00:00Z');

const zeile = (lineNo: number, rawText: string, totalPriceCents: number, lineType: ExtractedItem['lineType'] = 'article'): ExtractedItem => ({
	lineNo,
	rawText,
	lineType,
	quantity: null,
	unit: null,
	unitPriceCents: null,
	totalPriceCents,
	vatClass: 'A',
	appliesToLine: null
});

const bon = (items: ExtractedItem[], totalGrossCents: number | null): ExtractedReceipt => ({
	merchantName: 'Musterladen',
	merchantAddress: 'Musterstraße 1, 12345 Musterstadt',
	purchasedAt: '2026-12-07T10:15:00',
	totalGrossCents,
	currency: 'EUR',
	paymentMethod: 'bar',
	vatSummary: [],
	items
});

const k = (text: string, x: number, y: number, w = 60, h = 20): OcrZeileKurz => ({ text, box: [x, y, w, h], confidence: null });
// Erfundener Bon: der Apfelsaft kostet laut Rand 1,99, das Modell las 3,79.
const kaesten: OcrZeileKurz[] = [k('APFELSAFT NATURTRUEB', 10, 100, 200), k('1,99', 400, 100), k('A', 460, 100, 15)];
const ohne = { ocrText: null, ocrZeilen: null, warnings: [], ohneVorpruefung: false, now };

describe('nachbearbeiten', () => {
	it('nachbearbeiten: Rabatt wird negativ', () => {
		const { result } = nachbearbeiten(bon([zeile(1, 'Brot', 349), zeile(2, 'Rabatt', 50, 'discount')], 299), ohne);
		expect(result.items[1].totalPriceCents).toBe(-50);
	});

	it('ohne Kästen keine Randpreise', () => {
		const ohneKasten = kaesten.map((z) => ({ ...z, box: null })) as unknown as OcrZeileKurz[];
		const a = nachbearbeiten(bon([zeile(1, 'APFELSAFT NATURTRUEB', 379)], 199), { ...ohne, ocrZeilen: ohneKasten });
		expect(a.result.items[0].totalPriceCents).toBe(379);
		// Gegenprobe: mit Kästen greift die Randpreis-Korrektur samt Warnung.
		const b = nachbearbeiten(bon([zeile(1, 'APFELSAFT NATURTRUEB', 379)], 199), { ...ohne, ocrZeilen: kaesten });
		expect(b.result.items[0].totalPriceCents).toBe(199);
		expect(b.problems.some((p) => p.includes('auf 1,99 korrigiert'))).toBe(true);
	});

	it('keinBon nur mit OCR-Text', () => {
		const ohneText = nachbearbeiten(bon([zeile(1, 'Brot', 349)], 349), ohne);
		expect(ohneText.problems.some((p) => p.startsWith('kein_bon'))).toBe(false);
		const leer = nachbearbeiten(bon([zeile(1, 'Brot', 349)], 349), { ...ohne, ocrText: '' });
		expect(leer.problems).toContain('kein_bon_leer');
	});

	it("ohneVorpruefung hängt 'ohne_vorpruefung' an", () => {
		const { problems } = nachbearbeiten(bon([zeile(1, 'Brot', 349)], 349), { ...ohne, ocrText: '', ohneVorpruefung: true });
		expect(problems.at(-1)).toBe('ohne_vorpruefung');
		// Ohne Vorprüfung entfällt auch die Kein-Bon-Prüfung.
		expect(problems.some((p) => p.startsWith('kein_bon'))).toBe(false);
	});

	it('problems enthält checkPlausibility-Ergebnis zuerst', () => {
		const gelesen = bon([zeile(1, 'Brot', 349)], 500);
		const erwartet = checkPlausibility(gelesen, now);
		expect(erwartet.length).toBeGreaterThan(0);
		const { problems } = nachbearbeiten(gelesen, { ...ohne, warnings: ['modell_hinweis'] });
		expect(problems).toEqual([...erwartet, 'modell_hinweis']);
	});

	it('verwirft Mengen ohne Wirkung auf den Betrag', () => {
		const z = { ...zeile(1, 'Porree', 269), quantity: '5', unitPriceCents: 269 };
		const { result } = nachbearbeiten(bon([z], 269), ohne);
		expect(result.items[0].quantity).toBeNull();
	});

	it('nimmt das Kaufdatum aus der 22-stelligen Bonnummer', () => {
		const gelesen = { ...bon([zeile(1, 'Brot', 349)], 349), purchasedAt: '2026-09-05T10:15:00' };
		const { result } = nachbearbeiten(gelesen, { ...ohne, ocrText: 'Musterladen\nBrot 3,49 A\nSUMME 3,49\n0012345250926001007777\n' });
		expect(result.purchasedAt).toBe('2026-09-25T10:15:00');
	});

	it('ein nur ähnlicher Händlername wird angeglichen, aber als Prüfgrund gemeldet', () => {
		const { result, problems } = nachbearbeiten({ ...bon([zeile(1, 'Brot', 349)], 349), merchantName: 'Musterladcn Nond' }, { ...ohne, bekannteHaendler: ['Musterladen Nord'] });
		expect(result.merchantName).toBe('Musterladen Nord');
		expect(problems).toContain('haendler_angeglichen');
	});

	it('nur ohne Leerzeichen verlesen: angeglichen, kein Prüfgrund', () => {
		const { problems } = nachbearbeiten({ ...bon([zeile(1, 'Brot', 349)], 349), merchantName: 'MusterladenNord' }, { ...ohne, bekannteHaendler: ['Musterladen Nord'] });
		expect(problems).not.toContain('haendler_angeglichen');
	});

	it('gleicht den Händlernamen an einen bekannten Händler an', () => {
		const gelesen = { ...bon([zeile(1, 'Brot', 349)], 349), merchantName: 'MusterladenNord' };
		const { result } = nachbearbeiten(gelesen, { ...ohne, bekannteHaendler: ['Musterladen Nord'] });
		expect(result.merchantName).toBe('Musterladen Nord');
		expect(nachbearbeiten(gelesen, ohne).result.merchantName).toBe('MusterladenNord');
	});
});
