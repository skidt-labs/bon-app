/**
 * Helligkeit und Schaerfe eines Fotos VOR dem Hochladen (Entwurf 2026-10-30-warnung-pdf,
 * „Browser“). Rein, ohne DOM: `BildBearbeiten.svelte` holt das Graubild des Ausschnitts
 * (laengste Kante `MESS_KANTE`) und fragt hier. Ein Hinweis SPERRT NICHTS.
 *
 * Gemessen wird immer auf derselben Groesse — die Schaerfe (Varianz des Laplace-Filters)
 * haengt stark vom Massstab ab, und die Schwellen gelten nur fuer genau diese Kante.
 */

/** Laengste Kante des Messbilds in Pixeln. */
export const MESS_KANTE = 512;

/**
 * Unter diesen Werten gibt es einen Hinweis. Gemessen am 06.11.2026 mit
 * `einlesen/guete.run.test.ts` an den gespeicherten Bildern der 27 bestaetigten Bons, auf
 * MESS_KANTE: Helligkeit mindestens 128 (Median 177), Schaerfe mindestens 1061 (Median 2200).
 * Dieselben Bilder abgewandelt: auf 40 % abgedunkelt hoechstens Helligkeit 97; weichgezeichnet
 * (Sigma 2 bei 1600 px) hoechstens Schaerfe 36. Die Schwellen liegen mit Abstand zwischen
 * beiden — kein gut gelesener Bon loest aus, die schlechten Abwandlungen alle.
 */
export const GUETE_SCHWELLEN = { dunkel: 110, unscharf: 300 } as const;

export type GueteHinweis = 'dunkel' | 'unscharf';

export const GUETE_TEXT: Record<GueteHinweis, string> = {
	dunkel: 'Das Foto wirkt zu dunkel – lieber neu aufnehmen?',
	unscharf: 'Das Foto wirkt unscharf – lieber neu aufnehmen?'
};

/** Graubild aus RGBA (ITU-R BT.601, ganzzahlig gerundet). */
export function grauAus(rgba: Uint8ClampedArray): Uint8ClampedArray {
	const grau = new Uint8ClampedArray(rgba.length / 4);
	for (let i = 0; i < grau.length; i++) grau[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
	return grau;
}

/** Mittlere Helligkeit 0–255. */
export function helligkeit(grau: Uint8ClampedArray): number {
	let summe = 0;
	for (const g of grau) summe += g;
	return grau.length === 0 ? 0 : summe / grau.length;
}

/** Varianz des Laplace-Filters (4er-Nachbarschaft) ueber das Innere; 0 bei glatter Flaeche. */
export function schaerfe(grau: Uint8ClampedArray, breite: number, hoehe: number): number {
	if (breite < 3 || hoehe < 3) return 0;
	let n = 0;
	let summe = 0;
	let quadrate = 0;
	for (let y = 1; y < hoehe - 1; y++) {
		for (let x = 1; x < breite - 1; x++) {
			const i = y * breite + x;
			const l = grau[i - 1] + grau[i + 1] + grau[i - breite] + grau[i + breite] - 4 * grau[i];
			summe += l;
			quadrate += l * l;
			n++;
		}
	}
	const mittel = summe / n;
	return quadrate / n - mittel * mittel;
}

export function gueteHinweis(w: { helligkeit: number; schaerfe: number }): GueteHinweis | null {
	if (w.helligkeit < GUETE_SCHWELLEN.dunkel) return 'dunkel';
	if (w.schaerfe < GUETE_SCHWELLEN.unscharf) return 'unscharf';
	return null;
}

/** Die Bildgroesse, auf die `storeReceiptImage` speichert — die Schwellen sind daran gemessen. */
const SPEICHER_KANTE = 1600;

/**
 * Die Zwischengroessen fuers Verkleinern (Abschlusspruefung 0.14.0, Wichtig 4): wie beim
 * gespeicherten Bild erst auf hoechstens 1600 px, dann auf MESS_KANTE — jeweils mit guter
 * Glaettung. Ein einziger Schritt aus einem 4000-px-Foto liesse Sensorrauschen als Kanten
 * durch, und ein unscharfes Foto gaelte als scharf.
 */
export function messStufen(breite: number, hoehe: number): [number, number][] {
	const stufen: [number, number][] = [];
	let [b, h] = [breite, hoehe];
	for (const kante of [SPEICHER_KANTE, MESS_KANTE]) {
		const f = kante / Math.max(b, h);
		if (f < 1) {
			[b, h] = [Math.max(3, Math.round(b * f)), Math.max(3, Math.round(h * f))];
			stufen.push([b, h]);
		}
	}
	return stufen.length > 0 ? stufen : [[breite, hoehe]];
}
