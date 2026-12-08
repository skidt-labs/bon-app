/**
 * Die schnelle Lesung beim Hochladen (Entwurf 2026-10-30-warnung-pdf, „Server“).
 *
 * Liest das gespeicherte Bild einmal mit derselben OCR wie der Worker, solange der Mensch
 * noch mit dem Bon in der Hand dasteht: fehlt die Endsumme oder ist kaum Text lesbar, sagt
 * die App es SOFORT — nicht erst Minuten spaeter als „fehlgeschlagen“. Die Lesung geht in den
 * Auftrag (`ExtractJob.vorab`), damit der Worker nicht ein zweites Mal liest.
 *
 * Alles, was schiefgeht (Frist, kaputtes Werkzeug, Wurf), heisst `null`: dann laeuft alles
 * wie heute, ohne Warnung. Die Warnung ist eine Hilfe, kein Tor.
 */
import { pruefeOcrQualitaet } from '$lib/server/ocr/qualitaet';
import { kurz, laufDatenAus, type OcrAnbieter, type OcrAnbieterErgebnis, type OcrLaufDaten, type OcrZeileKurz } from '$lib/server/ocr/anbieter';
import { ocrKonfigurationAusEnv, waehleOcrAnbieter } from '$lib/server/ocr/konfiguration';
import { gruendeAus, type Grund } from '$lib/bons/hinweise';

/** Frist der Vorab-Lesung. PaddleOCR brauchte im Mittel 3,3 s, hoechstens 14 s (33 Laeufe). */
export const VORAB_FRIST_MS = 15_000;

export type VorabLesung = {
	/** Fuer welches gespeicherte Bild — der Worker nimmt die Lesung nur fuer genau dieses. */
	bildPfad: string;
	text: string;
	zeilen: OcrZeileKurz[] | null;
	lauf: OcrLaufDaten;
	/** `pdf-text`: der Text stammt aus der Textebene des PDFs, die OCR lieferte nur die Zeilen. */
	quelle: 'ocr' | 'pdf-text';
};

const ABGELAUFEN = Symbol('frist');

async function mitFrist<T>(p: Promise<T>, ms: number): Promise<T | typeof ABGELAUFEN> {
	let uhr: ReturnType<typeof setTimeout> | undefined;
	const frist = new Promise<typeof ABGELAUFEN>((r) => (uhr = setTimeout(() => r(ABGELAUFEN), ms)));
	try {
		return await Promise.race([p, frist]);
	} finally {
		clearTimeout(uhr);
	}
}

export async function vorabLesen(
	bild: Buffer,
	bildPfad: string,
	deps: { ocr: OcrAnbieter; mitBoxen: boolean; fristMs?: number; pdfText?: string | null }
): Promise<{ lesung: VorabLesung; gruende: Grund[] } | null> {
	const fristMs = deps.fristMs ?? VORAB_FRIST_MS;
	const start = Date.now();
	let ergebnis: OcrAnbieterErgebnis | null = null;
	try {
		const r = await mitFrist(deps.ocr.lies(bild, { timeoutMs: fristMs, mitBoxen: deps.mitBoxen }), fristMs);
		if (r !== ABGELAUFEN) ergebnis = r;
	} catch {
		ergebnis = null;
	}
	const zeilen = ergebnis?.status === 'gelesen' && ergebnis.zeilen ? kurz(ergebnis.zeilen) : null;

	// Eine brauchbare Textebene des PDFs geht vor: sie ist exakt, die OCR liefert nur die Zeilen.
	const pdfText = deps.pdfText?.trim() ? deps.pdfText : null;
	if (pdfText !== null) {
		const q = pruefeOcrQualitaet(pdfText);
		if (q.brauchbar) {
			const lauf: OcrLaufDaten =
				ergebnis && ergebnis.status !== 'werkzeugKaputt'
					? laufDatenAus(ergebnis)
					: { engine: deps.ocr.name, durationMs: Date.now() - start, options: { quelle: 'pdf-text' } };
			return { lesung: { bildPfad, text: pdfText, zeilen, lauf, quelle: 'pdf-text' }, gruende: gruendeAus(q) };
		}
	}

	if (!ergebnis || ergebnis.status === 'werkzeugKaputt') return null;
	const text = ergebnis.status === 'gelesen' ? ergebnis.text : '';
	return {
		lesung: { bildPfad, text, zeilen, lauf: laufDatenAus(ergebnis), quelle: 'ocr' },
		gruende: gruendeAus(pruefeOcrQualitaet(text))
	};
}

/** Dieselbe OCR wie der Worker (extraction/index.ts) — aus der Umgebung. */
export function vorabAnbieter(env: NodeJS.ProcessEnv = process.env): { ocr: OcrAnbieter; mitBoxen: boolean } {
	const k = ocrKonfigurationAusEnv(env);
	return { ocr: waehleOcrAnbieter(k.engine, { paddleUrl: k.paddleUrl }), mitBoxen: k.mitBoxen };
}
