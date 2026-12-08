/**
 * Warum ein gerade hochgeladener Bon schwierig aussieht (Entwurf 2026-10-30-warnung-pdf).
 *
 * Bewusst weiter gefasst als der Fehlschlag: ohne Datum oder Summenzeile liest der Worker
 * trotzdem weiter — die Warnung sagt nur „lieber neu fotografieren, solange der Bon noch da
 * ist“. Ein Text fuer App und Bot.
 */
import type { OcrQualitaet } from '$lib/server/ocr/qualitaet';

export type Grund = 'kaum_text' | 'keine_endsumme' | 'kein_datum';

export const GRUND_TEXT: Record<Grund, string> = {
	kaum_text: 'Kaum Text lesbar',
	keine_endsumme: 'Endsumme nicht gefunden',
	kein_datum: 'Kein Datum gefunden'
};

/** `kaum_text` steht allein — die beiden anderen sind darin enthalten. */
export function gruendeAus(q: Pick<OcrQualitaet, 'brauchbar' | 'hatSummenzeile' | 'hatDatum'>): Grund[] {
	if (!q.brauchbar) return ['kaum_text'];
	const g: Grund[] = [];
	if (!q.hatSummenzeile) g.push('keine_endsumme');
	if (!q.hatDatum) g.push('kein_datum');
	return g;
}

/** „Endsumme nicht gefunden und kein Datum gefunden“ — erster Buchstabe gross, Rest klein angeschlossen. */
export function grundTexte(gruende: Grund[]): string {
	const teile = gruende.map((g, i) => (i === 0 ? GRUND_TEXT[g] : GRUND_TEXT[g][0].toLowerCase() + GRUND_TEXT[g].slice(1)));
	if (teile.length <= 1) return teile[0] ?? '';
	return `${teile.slice(0, -1).join(', ')} und ${teile.at(-1)}`;
}
