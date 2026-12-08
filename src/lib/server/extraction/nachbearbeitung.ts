import { checkPlausibility } from '$lib/server/validation/plausibility';
import { randPreiseAnwenden } from './randpreise';
import { mengenzeilenAnwenden } from './mengenzeilen';
import { mengenOhneWirkung } from './mengen-ohne-wirkung';
import { datumAusStrichcode } from './strichcode-datum';
import { haendlerAngleichung } from './haendler-angleichen';
import { vorzeichenAngleichen } from '$lib/bons/zeilenarten';
import { keinKassenbon } from '$lib/server/ocr/kein-bon';
import type { OcrZeileKurz } from '$lib/server/ocr/anbieter';
import type { ExtractedReceipt } from './schema';

/** Prüfgrund: Händlername nur über den Abstand an einen bekannten angeglichen. */
export const HAENDLER_ANGEGLICHEN = 'haendler_angeglichen';

export type NachbearbeitungsOptionen = {
	ocrText: string | null;
	ocrZeilen: OcrZeileKurz[] | null;
	warnings: string[];
	ohneVorpruefung: boolean;
	now: Date;
	/** Händlernamen bestätigter Bons des Haushalts — verlesene Namen werden daran angeglichen. */
	bekannteHaendler?: string[];
};

/**
 * Alles, was nach der Modellantwort und vor dem Speichern mit dem Bon geschieht — als reine
 * Funktion, damit Worker und Messlauf (Erkennung optimieren, 2026-12-08) dasselbe tun.
 */
export function nachbearbeiten(
	gelesen: ExtractedReceipt,
	o: NachbearbeitungsOptionen
): { result: ExtractedReceipt; problems: string[] } {
	// 0.12.0: Preise vom rechten Rand der eigenen Zeile (randpreise.ts). Steht ein
	// Modell-Preis nirgends oder nur in der Zeilenmitte, gilt der Randbetrag der Reihe,
	// deren Text zum Artikel passt. Vor der Summenprobe, damit sie den korrigierten Preis sieht.
	let result = gelesen;
	let randWarnungen: string[] = [];
	if (o.ocrZeilen?.some((z) => z.box)) {
		const nachgebessert = randPreiseAnwenden(gelesen.items, o.ocrZeilen);
		if (nachgebessert.warnungen.length > 0) {
			result = { ...gelesen, items: nachgebessert.items };
			randWarnungen = nachgebessert.warnungen;
		}
		// 0.13.0: Mengenzeilen („2 x 1,09“) stehen mal ueber, mal unter ihrer Ware — die
		// gehoert, deren Randbetrag Menge × Preis ist (mengenzeilen.ts). Nach den Randpreisen,
		// damit sie den korrigierten Betrag vergleicht. Mengenprobe 06.11.2026: 0 richtige veraendert.
		const mengen = mengenzeilenAnwenden(result.items, o.ocrZeilen);
		if (mengen.warnungen.length > 0) {
			result = { ...result, items: mengen.items };
			randWarnungen = [...randWarnungen, ...mengen.warnungen];
		}
	}
	// Erkennung optimieren (08.12.2026): Mengen ohne Wirkung auf den Betrag verwerfen — nach den
	// Randpreisen und Mengenzeilen, damit der Betrag schon der Randbetrag ist. Geld bleibt gleich.
	result = { ...result, items: mengenOhneWirkung(result.items).items };
	// Abschlusspruefung 0.12.0: Rabatt und Pfandrueckgabe sind immer negativ — schon hier,
	// damit Summenprobe und Pruefansicht sehen, was gespeichert wird.
	result = { ...result, items: vorzeichenAngleichen(result.items) };
	// `warnings` des Modells werden ueber needsReviewReason sichtbar (Review-Ansicht, Posteingang);
	// checkPlausibility deckt die fehlende Endsumme selbst ueber 'missing_total' ab.
	// Erkennung optimieren (08.12.2026): verlesenen Händlernamen an einen bekannten angleichen.
	const haendler = haendlerAngleichung(result.merchantName, o.bekannteHaendler ?? []);
	if (haendler.name !== result.merchantName) result = { ...result, merchantName: haendler.name };
	// Erkennung optimieren (08.12.2026): Kaufdatum aus der 22-stelligen Bonnummer (strichcode-datum.ts).
	const datum = datumAusStrichcode(result.purchasedAt, o.ocrText, o.warnings);
	if (datum.purchasedAt !== result.purchasedAt) result = { ...result, purchasedAt: datum.purchasedAt };
	const problems = [...checkPlausibility(result, o.now), ...datum.warnings, ...randWarnungen];
	// Nur über den Abstand angeglichen: vielleicht ein anderer Laden — ein Mensch sieht hin.
	if (haendler.art === 'nah') problems.push(HAENDLER_ANGEGLICHEN);
	// Kein Kassenbon? Nur beim Textweg (der Bildweg hat keinen OCR-Text) und nicht, wenn
	// ein Mensch schon „Doch ein Bon" gesagt hat (Entwurf 2026-09-27-kein-bon).
	const keinBon = o.ocrText !== null && !o.ohneVorpruefung ? keinKassenbon(o.ocrText) : null;
	if (keinBon) problems.push(keinBon);
	// Ohne Vorpruefung kann das Modell aus Kauderwelsch einen Bon erfinden (Pruefung
	// 27.09.2026) — der Hinweis bittet, jede Zahl mit dem Bild zu vergleichen.
	if (o.ohneVorpruefung) problems.push('ohne_vorpruefung');
	return { result, problems };
}
