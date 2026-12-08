import { describe, it, expect } from 'vitest';
import { datumAusStrichcode } from './strichcode-datum';
import { KAUFDATUM_VERWORFEN } from './ocr-text-provider';

// Erfundene Bons im Aufbau des Musterladens: 22-stellige Nummer, Stelle 8–13 = TTMMJJ,
// darunter Datum und Uhrzeit zusammengeklebt, die erste Ziffer abgerissen.
const text = (code: string, fuss: string) => `Musterladen\nBrot\n2,49 A\nSUMME 2,49\n${code}\nDatum Uhrzeit\n${fuss}\n`;

describe('datumAusStrichcode', () => {
	it('ergänzt ein fehlendes Kaufdatum samt Uhrzeit und nimmt den Hinweis zurück', () => {
		const r = datumAusStrichcode(null, text('0012345150926001007777', '5.09.2614:07'), [KAUFDATUM_VERWORFEN, 'anderer Hinweis']);
		expect(r.purchasedAt).toBe('2026-09-15T14:07:00');
		expect(r.warnings).toEqual(['anderer Hinweis']);
	});

	it('berichtigt einen Tag mit abgerissener Ziffer und behält die gelesene Uhrzeit', () => {
		const r = datumAusStrichcode('2026-09-05T14:07:00', text('0012345250926001007777', '5.09.2614:07'), []);
		expect(r.purchasedAt).toBe('2026-09-25T14:07:00');
	});

	it('ersetzt einen Tag nur im selben Monat und Jahr — sonst ist die Nummer kein Beleg', () => {
		const r = datumAusStrichcode('2026-11-05T14:07:00', text('0012345250926001007777', '5.11.2614:07'), []);
		expect(r.purchasedAt).toBe('2026-11-05T14:07:00');
	});

	it('lässt ein passendes Datum unverändert', () => {
		const r = datumAusStrichcode('2026-09-25T14:07:31', text('0012345250926001007777', '25.09.2614:07'), []);
		expect(r.purchasedAt).toBe('2026-09-25T14:07:31');
	});

	it('ohne 22-stellige Nummer bleibt alles, wie es ist', () => {
		const r = datumAusStrichcode(null, text('00123452509260010077', '25.09.2614:07'), [KAUFDATUM_VERWORFEN]);
		expect(r).toEqual({ purchasedAt: null, warnings: [KAUFDATUM_VERWORFEN] });
	});

	it('zwei Nummern mit verschiedenen Daten: nichts ändern', () => {
		const t = text('0012345250926001007777', '25.09.2614:07') + '0012345260926001007777\n';
		expect(datumAusStrichcode('2026-09-05T14:07:00', t, []).purchasedAt).toBe('2026-09-05T14:07:00');
	});

	it('eine Nummer ohne gültiges Datum an Stelle 8–13 wird nicht genutzt', () => {
		expect(datumAusStrichcode('2026-09-05T14:07:00', text('0012345993426001007777', ''), []).purchasedAt).toBe('2026-09-05T14:07:00');
	});

	it('fehlendes Datum ohne lesbare Uhrzeit: nicht raten, Hinweis bleibt', () => {
		const r = datumAusStrichcode(null, text('0012345250926001007777', 'unleserlich'), [KAUFDATUM_VERWORFEN]);
		expect(r).toEqual({ purchasedAt: null, warnings: [KAUFDATUM_VERWORFEN] });
	});

	it('ohne OCR-Text (Bildweg) bleibt alles, wie es ist', () => {
		expect(datumAusStrichcode('2026-09-05T14:07:00', null, [])).toEqual({ purchasedAt: '2026-09-05T14:07:00', warnings: [] });
	});
});
