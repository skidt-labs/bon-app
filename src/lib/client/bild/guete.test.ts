import { describe, it, expect } from 'vitest';
import { grauAus, helligkeit, schaerfe, gueteHinweis, messStufen, GUETE_SCHWELLEN, GUETE_TEXT, MESS_KANTE } from './guete';

const flaeche = (w: number, h: number, wert: number) => new Uint8ClampedArray(w * h).fill(wert);
/** Schwarz-weisse Streifen, 2 px breit — viel Kante, also scharf. */
const streifen = (w: number, h: number) => Uint8ClampedArray.from({ length: w * h }, (_, i) => ((i % w) >> 1) % 2 ? 255 : 0);

describe('grauAus', () => {
	it('gewichtete Helligkeit aus RGBA', () => {
		expect([...grauAus(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]))]).toEqual([255, 0, 76]);
	});
});

describe('helligkeit', () => {
	it('Mittelwert 0–255', () => {
		expect(helligkeit(flaeche(4, 4, 200))).toBe(200);
		expect(helligkeit(Uint8ClampedArray.from([0, 255]))).toBe(127.5);
	});
});

describe('schaerfe', () => {
	it('glatte Flaeche: 0', () => expect(schaerfe(flaeche(20, 20, 128), 20, 20)).toBe(0));
	it('Streifen: deutlich ueber 0', () => expect(schaerfe(streifen(20, 20), 20, 20)).toBeGreaterThan(1000));
	it('zu klein: 0', () => expect(schaerfe(flaeche(2, 2, 0), 2, 2)).toBe(0));
});

describe('gueteHinweis', () => {
	it('dunkel geht vor unscharf', () => {
		expect(gueteHinweis({ helligkeit: GUETE_SCHWELLEN.dunkel - 1, schaerfe: 0 })).toBe('dunkel');
	});
	it('unscharf', () => {
		expect(gueteHinweis({ helligkeit: 200, schaerfe: GUETE_SCHWELLEN.unscharf - 1 })).toBe('unscharf');
	});
	it('gut: null, auch genau an den Schwellen', () => {
		expect(gueteHinweis({ helligkeit: GUETE_SCHWELLEN.dunkel, schaerfe: GUETE_SCHWELLEN.unscharf })).toBeNull();
	});
	it('Texte und Messkante', () => {
		expect(GUETE_TEXT.dunkel).toBe('Das Foto wirkt zu dunkel – lieber neu aufnehmen?');
		expect(GUETE_TEXT.unscharf).toBe('Das Foto wirkt unscharf – lieber neu aufnehmen?');
		expect(MESS_KANTE).toBe(512);
	});
});

// Abschlusspruefung 0.14.0, Wichtig 4: wie das gespeicherte Bild — erst auf hoechstens 1600 px
// (storeReceiptImage), dann auf MESS_KANTE. Ein einziger grober Schritt aus 4000 px liesse
// Rauschen als „Schaerfe“ durch.
describe('messStufen', () => {
	it('grosses Foto: 1600, dann 512', () => {
		expect(messStufen(3000, 4000)).toEqual([
			[1200, 1600],
			[384, 512]
		]);
	});
	it('kleiner als 1600: nur der Schritt auf 512', () => {
		expect(messStufen(800, 1000)).toEqual([[410, 512]]);
	});
	it('kleiner als 512: unveraendert', () => {
		expect(messStufen(300, 400)).toEqual([[300, 400]]);
	});
});
