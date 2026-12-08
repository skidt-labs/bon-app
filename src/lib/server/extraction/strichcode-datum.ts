import { KAUFDATUM_VERWORFEN } from './ocr-text-provider';

/**
 * Kaufdatum aus der 22-stelligen Bonnummer (Erkennung optimieren, 08.12.2026).
 *
 * Manche Kassen (gemessen: alle EDEKA-Märkte im Bestand) drucken eine 22-stellige Nummer,
 * deren Stellen 8–13 das Kaufdatum als TTMMJJ tragen. Gemessen an allen Bons aller Haushalte:
 * 13 von 13 Nummern trugen genau das bestätigte Datum. Die Datumszeile selbst steht dagegen
 * oft am Bildrand und verliert die erste Ziffer („5.09.2607:53“ statt 25.09.) — dann las das
 * Modell den falschen Tag, oder die Datumsregel verwarf das Datum ganz.
 *
 * Regel: genau ein gültiges Datum aus solchen Nummern →
 *  - Kaufdatum fehlt: Datum + Uhrzeit, die am Jahr klebt („…2614:07“); ohne Uhrzeit nichts.
 *    Dann ist auch der Hinweis KAUFDATUM_VERWORFEN erledigt.
 *  - Kaufdatum mit anderem Tag im selben Monat und Jahr: Tag aus der Nummer, Uhrzeit bleibt.
 * `purchasedAt` ist die Ortszeit-Zeichenkette des Modells (JJJJ-MM-TTTHH:MM:SS).
 */
export function datumAusStrichcode(
	purchasedAt: string | null,
	ocrText: string | null,
	warnings: string[]
): { purchasedAt: string | null; warnings: string[] } {
	const unveraendert = { purchasedAt, warnings };
	if (ocrText === null) return unveraendert;
	const daten = new Set<string>();
	for (const m of ocrText.matchAll(/(?<!\d)\d{7}(\d{2})(\d{2})(\d{2})\d{9}(?!\d)/g)) {
		const [tag, monat, jahr] = [Number(m[1]), Number(m[2]), 2000 + Number(m[3])];
		const d = new Date(Date.UTC(jahr, monat - 1, tag));
		if (d.getUTCFullYear() === jahr && d.getUTCMonth() === monat - 1 && d.getUTCDate() === tag) {
			daten.add(`${jahr}-${m[2]}-${m[1]}`);
		}
	}
	if (daten.size !== 1) return unveraendert;
	const [datum] = daten;

	if (purchasedAt === null) {
		const jj = datum.slice(2, 4);
		const zeit = ocrText.match(new RegExp(`${jj}\\s*([01]\\d|2[0-3]):([0-5]\\d)(?!\\d)`));
		if (!zeit) return unveraendert;
		return { purchasedAt: `${datum}T${zeit[1]}:${zeit[2]}:00`, warnings: warnings.filter((w) => w !== KAUFDATUM_VERWORFEN) };
	}
	if (purchasedAt.slice(0, 10) === datum) return unveraendert;
	// Nur einen Tag berichtigen, nicht Monat oder Jahr: gemessen ist der Fall „erste Ziffer des
	// Tags abgerissen“. Weicht mehr ab, ist die Nummer vielleicht gar kein Datum (Review 08.12.).
	if (purchasedAt.slice(0, 7) !== datum.slice(0, 7)) return unveraendert;
	return { purchasedAt: `${datum}${purchasedAt.slice(10)}`, warnings };
}
