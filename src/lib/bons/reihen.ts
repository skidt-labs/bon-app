/**
 * Bon-Zeilen aus OCR-Kaesten — und der Betrag an ihrem rechten Rand.
 *
 * Ein Eintrag von PaddleOCR ist ein TEXTKASTEN, nicht die Bon-Zeile: „MILCH 1,5%“, „1,09“
 * und „A“ sind drei Kaesten nebeneinander. Gemessen an den bestaetigten Bons (06.11.2026):
 * jeder von Hand eingetragene Preis steht am rechten Rand seiner Bon-Zeile; von 33
 * Preis-Korrekturen hatte das Modell 17-mal den Randbetrag einer anderen Zeile, 12-mal
 * einen Betrag, der nirgends steht, 3-mal eine Zahl aus der Zeilenmitte.
 *
 * Rein, kein Netz, keine Datenbank. Liegt in $lib/bons, weil die Pruefansicht (Hinweis
 * „Im Bild steht …“) und der Worker (Nachbesserung) dieselbe Regel brauchen.
 */
import { betraegeInCent, betraegeMitStelle } from './betraege';
import { geradeMitten, neigungAus, type Ecken } from './neigung';

/**
 * Ein OCR-Kasten. `OcrZeileKurz` ist damit vertraeglich; Rahmen [x, y, Breite, Hoehe].
 * `ecken` (seit 0.15.0, nur PaddleOCR): die vier schraegen Ecken — daraus die Neigung.
 */
export type Kasten = { text: string; box?: [number, number, number, number]; ecken?: Ecken };

/** Ein Steuerkennzeichen ganz rechts („A“, „B“, „*“) — kein Betrag, zaehlt nicht als Rand. */
const STEUERKENNZEICHEN = /^\s*[A-Z0-9*]{1,2}\s*$/;

/**
 * PaddleOCR klebt das Steuerkennzeichen oft an den Preis: „1,99A“, „2,49AW“, „0,99EUR“.
 * `BETRAG_REGEX` verlangt hinter den zwei Nachkommastellen eine Wortgrenze und fand darin
 * KEINEN Betrag — an den bestaetigten Bons (06.11.2026) gemessen: 43 Kaesten „…A“, 12
 * „…B“, 4 „…AW/BW“, 4 „…EUR“; von 15 Preisen, die angeblich nirgends standen, steckten 14
 * in genau so einem Kasten. Hier wird nur fuer die Reihen ein Leerzeichen dazwischen
 * gesetzt; die Regex selbst (und damit der Torwaechter) bleibt, wie sie gemessen ist.
 *
 * Erkennung optimieren (08.12.2026): Kassen mit Steuerziffer statt -buchstabe drucken sie
 * ebenso angeklebt („2.992“ = 2,99 € mit Satz 2). Abgetrennt wird nur, wenn der Kasten aus
 * nichts anderem besteht und die Ziffer 1 oder 2 ist — ein Gewicht wie „0,470“ bleibt.
 */
function kastenText(text: string): string {
	return text
		.replace(/(\d\s*[.,]\s*\d{2})(?=(?:[A-C]W?|EUR)\b)/g, '$1 ')
		.replace(/^(\s*-?\d+\s*[.,]\s*\d{2})([12])(\s*)$/, '$1 $2$3');
}

/** Betraege eines Kastens in Cent, mit angeklebtem Steuerkennzeichen gelesen. */
function betraegeImKasten(text: string): number[] {
	return betraegeInCent(kastenText(text));
}

/**
 * Indizes je Bon-Zeile, von oben nach unten, innerhalb links nach rechts. Nur Kaesten
 * mit Rahmen. Ein Kasten gehoert zur laufenden Reihe, wenn seine Mitte weniger als die
 * halbe Hoehe (die groessere von Kasten und Reihe) von der Reihenmitte entfernt liegt —
 * das haelt den leicht versetzten Preiskasten eines schief fotografierten Bons in seiner
 * Zeile, ohne die naechste Zeile zu schlucken.
 */
/**
 * Die Neigung, mit der `reihen()` rechnet (0.15.0, Entwurf 2026-12-03-neigung).
 *
 * Ohne Ecken 0 — alte Laeufe und Tesseract wie vorher. Mit Ecken: ausgehend vom Median der
 * Kastenwinkel (`neigungAus`) wird in ±3° (Schritt 0,25°) der Winkel gesucht, der die meisten
 * VOLLSTAENDIGEN Bon-Zeilen ergibt — links ein Kasten mit Buchstaben, rechts davon einer mit
 * Betrag. Gleichstand: der Winkel naeher am Median. Grund (Pruefstand 03.12.2026, 33 Bons,
 * 222 Paare Name/Preis): der Median allein brachte 198 Paare in eine Reihe und trennte 5
 * vorher richtige; die Suche 204 und 2 — beide oben auf gewellten Bons. Oertliche Winkel
 * (Fenster, Baender) waren schlechter.
 *
 * **Gedeckelt** (Abschlusspruefung 04.12.2026): die Suche weicht nur so weit vom Median ab,
 * dass sich der rechteste Kasten gegen den linkesten um hoechstens 0,4 Kastenhoehen
 * verschiebt. Eine Reihe faengt erst ab einer halben Hoehe Abstand eine neue an — so kann die
 * Suche keinen Preis in die Nachbarzeile ziehen. Ohne Deckel fand sie auf einem GERADEN Bon
 * mit zwei Waagenartikeln (Name allein, Gewicht und Preis darunter) 1,5°, und jeder Preis
 * stand neben dem Artikel darueber: dort gab es so mehr „vollstaendige“ Zeilen.
 */
const DECKEL_HOEHEN = 0.4;
const SUCHE_SCHRITTE = 12;
const SUCHE_SCHRITT = (0.25 * Math.PI) / 180;
const neigungen = new WeakMap<Kasten[], number>();

const NAME = /[A-Za-zÄÖÜäöüß]{3,}/;

function vollstaendigeZeilen(kaesten: Kasten[], r: number[][]): number {
	let n = 0;
	for (const z of r) {
		const name = z.findIndex((i) => NAME.test(kaesten[i].text) && betraegeImKasten(kaesten[i].text).length === 0);
		if (name >= 0 && z.slice(name + 1).some((i) => betraegeImKasten(kaesten[i].text).length > 0)) n++;
	}
	return n;
}

export function bonNeigung(kaesten: Kasten[]): number {
	const bekannt = neigungen.get(kaesten);
	if (bekannt !== undefined) return bekannt;
	let best = 0;
	if (kaesten.some((k) => k.ecken && k.box)) {
		const median = neigungAus(kaesten);
		const mitRahmen = kaesten.filter((k) => k.box);
		const hoehen = geradeMitten(kaesten, median).map((m) => m.h).sort((a, b) => a - b);
		const hMedian = hoehen[Math.floor(hoehen.length / 2)] ?? 0;
		const breite = Math.max(...mitRahmen.map((k) => k.box![0] + k.box![2])) - Math.min(...mitRahmen.map((k) => k.box![0]));
		const deckel = breite > 0 ? Math.atan((DECKEL_HOEHEN * hMedian) / breite) : 0;
		const schritte = Math.min(SUCHE_SCHRITTE, Math.floor(deckel / SUCHE_SCHRITT));
		let bestZahl = -1;
		// 0, +1, -1, +2, -2 … — bei Gleichstand gewinnt so der Winkel naeher am Median.
		for (let s = 0; s <= 2 * schritte; s++) {
			const w = median + (s % 2 ? 1 : -1) * Math.ceil(s / 2) * SUCHE_SCHRITT;
			const zahl = vollstaendigeZeilen(kaesten, gruppiere(kaesten, w));
			if (zahl > bestZahl) {
				bestZahl = zahl;
				best = w;
			}
		}
	}
	neigungen.set(kaesten, best);
	return best;
}

export function reihen(kaesten: Kasten[]): number[][] {
	return gruppiere(kaesten, bonNeigung(kaesten));
}

/** Die Reihen bei gegebener Neigung — Mitten vorher gerade gerechnet (neigung.ts). */
function gruppiere(kaesten: Kasten[], winkel: number): number[][] {
	const indizes = kaesten.flatMap((k, i) => (k.box ? [i] : []));
	const mitten = geradeMitten(kaesten, winkel);
	const mitRahmen = indizes
		.map((i, j) => ({ i, ...mitten[j] }))
		.sort((a, b) => a.mitte - b.mitte || a.x - b.x);

	const ergebnis: { glieder: typeof mitRahmen; mitte: number; h: number }[] = [];
	for (const e of mitRahmen) {
		const letzte = ergebnis.at(-1);
		if (letzte && Math.abs(e.mitte - letzte.mitte) < Math.max(e.h, letzte.h) * 0.5) {
			letzte.glieder.push(e);
			const n = letzte.glieder.length;
			letzte.mitte = letzte.glieder.reduce((s, g) => s + g.mitte, 0) / n;
			letzte.h = letzte.glieder.reduce((s, g) => s + g.h, 0) / n;
		} else {
			ergebnis.push({ glieder: [e], mitte: e.mitte, h: e.h });
		}
	}
	return ergebnis.map((r) => [...r.glieder].sort((a, b) => a.x - b.x).map((g) => g.i));
}

/** Die Reihe, die `index` enthaelt. Ohne Rahmen: nur `[index]`. */
export function reiheVon(kaesten: Kasten[], index: number): number[] {
	if (!kaesten[index]?.box) return [index];
	return reihen(kaesten).find((r) => r.includes(index)) ?? [index];
}

/**
 * Der Randkasten einer Reihe (Stelle in `reihe`) und sein Betrag in Cent, sonst null.
 * Der rechteste Kasten; ist er ein Steuerkennzeichen, der davor. Darin der LETZTE Betrag;
 * ein Minus direkt davor oder dahinter („-0,50“, „0,25-“) macht ihn negativ.
 */
export function randStelle(kaesten: Kasten[], reihe: number[]): { stelle: number; cents: number } | null {
	if (reihe.length === 0) return null;
	let stelle = reihe.length - 1;
	const rechts = kaesten[reihe[stelle]].text;
	if (stelle > 0 && STEUERKENNZEICHEN.test(rechts) && betraegeImKasten(rechts).length === 0) stelle--;
	const text = kastenText(kaesten[reihe[stelle]].text);
	const letzter = betraegeMitStelle(text).at(-1);
	if (!letzter) return null;
	const negativ = /^\s*-/.test(text.slice(letzter.ende)) || /-\s*$/.test(text.slice(0, letzter.start));
	return { stelle, cents: negativ ? -letzter.cent : letzter.cent };
}

/** Der Betrag am rechten Rand der Reihe in Cent (negativ bei Minus), sonst null. */
export function randBetrag(kaesten: Kasten[], reihe: number[]): number | null {
	return randStelle(kaesten, reihe)?.cents ?? null;
}

/** Alle Reihen: die mit Rahmen, dazu jeder Kasten ohne Rahmen als eigene Reihe. */
export function alleReihen(kaesten: Kasten[]): number[][] {
	const ohne = kaesten.flatMap((k, i) => (k.box ? [] : [[i]]));
	return [...reihen(kaesten), ...ohne];
}

/**
 * Wo ein Betrag (ohne Vorzeichen) im Bild steht: als Randbetrag irgendeiner Reihe, sonst
 * irgendwo in einem Kasten (Zeilenmitte: Einzelpreis, Gewicht, €/kg), sonst nirgends.
 */
export function ortImBild(kaesten: Kasten[], cents: number): 'rand' | 'mitte' | 'nirgends' {
	const betrag = Math.abs(cents);
	for (const r of alleReihen(kaesten)) {
		const rand = randBetrag(kaesten, r);
		if (rand !== null && Math.abs(rand) === betrag) return 'rand';
	}
	if (kaesten.some((k) => betraegeImKasten(k.text).includes(betrag))) return 'mitte';
	return 'nirgends';
}

/**
 * Der OCR-Text fuers Modell, Bon-Zeile fuer Bon-Zeile (0.15.0): je Reihe die Kaesten von
 * links nach rechts mit `trenner`, die Reihen untereinander; Kaesten ohne Rahmen am Ende.
 *
 * Vorher ging der Text Kasten fuer Kasten in der Reihenfolge der Engine hinaus — Name
 * und Preis standen dann oft auf getrennten Zeilen, bei schiefen Bons nicht einmal
 * nebeneinander, und das Modell musste sie selbst wieder paaren.
 */
export function modellText(kaesten: Kasten[], trenner = '  '): string {
	return alleReihen(kaesten)
		.map((r) => r.map((i) => kaesten[i].text).join(trenner))
		.join('\n');
}
