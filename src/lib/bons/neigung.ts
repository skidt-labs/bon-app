/**
 * Die Neigung eines Bons aus den Ecken seiner OCR-Kaesten (Entwurf 2026-12-03-neigung).
 *
 * Gemessen am 03.12.2026 an 33 bestaetigten Bons: ab rund 2° Neigung rutscht der Preis
 * rechts in die Nachbarzeile seines Namens (2–3°: 13 von 19 Paaren, ab 3°: alle), und das
 * Modell liest ihn dann in 75 % der Faelle falsch. PaddleOCR kennt die Neigung jedes
 * Kastens (vier schraege Ecken); der Dienst reicht sie seit 0.15.0 als `ecken` durch.
 *
 * Rein, kein Netz, keine Datenbank — laeuft im Worker und in der Pruefansicht.
 * Ohne Ecken ist die Neigung 0: alte Laeufe und Tesseract verhalten sich wie vorher.
 */
import type { Kasten } from './reihen';

/** Oben-links, oben-rechts, unten-rechts, unten-links — in Bildkoordinaten. */
export type Ecken = [[number, number], [number, number], [number, number], [number, number]];

/** Ein einzelner Kasten, der steiler liegt, ist kein Zeichen fuer den Bon (Stempel, Kritzelei). */
const MAX_KASTEN_WINKEL = (15 * Math.PI) / 180;
/** Nur lange Kaesten: die Oberkante von „A“ oder „1“ ist zu kurz fuer einen verlaesslichen Winkel. */
const MIN_SEITENVERHAELTNIS = 2;
const MIN_KAESTEN = 3;

const laenge = (a: [number, number], b: [number, number]) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function median(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Neigung in Bogenmass (positiv: rechts tiefer). Median der Oberkanten langer Kaesten; zu wenige → 0. */
export function neigungAus(kaesten: Kasten[]): number {
	const winkel: number[] = [];
	for (const k of kaesten) {
		const e = k.ecken;
		if (!e) continue;
		const oben = laenge(e[0], e[1]);
		const links = laenge(e[0], e[3]);
		if (links <= 0 || oben < links * MIN_SEITENVERHAELTNIS) continue;
		const w = Math.atan2(e[1][1] - e[0][1], e[1][0] - e[0][0]);
		if (Math.abs(w) > MAX_KASTEN_WINKEL) continue;
		winkel.push(w);
	}
	return winkel.length >= MIN_KAESTEN ? median(winkel) : 0;
}

/**
 * Je Kasten mit Rahmen (in Reihenfolge der Kaesten mit Rahmen): Mitte um `-winkel` gedreht
 * und die echte Kastenhoehe. Mit Ecken ist das die linke Kante — der umschliessende Rahmen
 * eines schiefen Kastens ist hoeher als die Schrift und wuerde die Reihen-Toleranz aufblaehen.
 */
export function geradeMitten(kaesten: Kasten[], winkel: number): { x: number; mitte: number; h: number }[] {
	const c = Math.cos(winkel);
	const s = Math.sin(winkel);
	return kaesten.flatMap((k) => {
		if (!k.box) return [];
		const mx = k.box[0] + k.box[2] / 2;
		const my = k.box[1] + k.box[3] / 2;
		const h = k.ecken ? laenge(k.ecken[0], k.ecken[3]) : k.box[3];
		const x = winkel === 0 ? k.box[0] : mx * c + my * s - k.box[2] / 2;
		const mitte = winkel === 0 ? my : -mx * s + my * c;
		return [{ x, mitte, h }];
	});
}
