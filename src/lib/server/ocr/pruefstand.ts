/**
 * Pruefstand fuer die Neigungskorrektur (Entwurf 2026-12-03-neigung): misst an bestaetigten
 * Bons, wie oft der Preiskasten eines Artikels in derselben Reihe steht wie sein Name — mit
 * und ohne Ecken — und wie oft das Modell einen Preis anders liest als der Mensch bestaetigt hat.
 *
 * Rein: keine Datenbank, kein Netz. Gibt NUR Zaehler zurueck, nie Texte oder Betraege,
 * damit die Ausgabe der Messlaeufe gefahrlos im Terminal stehen kann.
 */
import { reihen, type Kasten } from '$lib/bons/reihen';
import { neigungAus } from '$lib/bons/neigung';
import { betraegeInCent } from '$lib/bons/betraege';
import { MONETAER, type LineType } from '$lib/bons/zeilenarten';
import { aehnlichkeit } from './zuordnung';

export type Artikel = { rawText: string; totalPriceCents: number };
export type PruefBon = { kaesten: Kasten[]; artikel: Artikel[] };

/** Ab dieser Aehnlichkeit gilt ein Name als gefunden — derselbe Wert wie in `zuordnung.ts`. */
const NAME_SCHWELLE = 0.34;
/** So weit (in Kastenhoehen) darf der Preiskasten senkrecht vom Namen entfernt sein. */
const MAX_ABSTAND_HOEHEN = 4;

/** Wie reihen.ts: ein angeklebtes Steuerkennzeichen („1,79A“) vom Betrag trennen. */
const betraege = (t: string) => betraegeInCent(t.replace(/(\d\s*[.,]\s*\d{2})(?=(?:[A-C]W?|EUR)\b)/g, '$1 '));
const mitte = (b: [number, number, number, number]) => ({ x: b[0] + b[2] / 2, y: b[1] + b[3] / 2 });

/**
 * Namenskasten n und Preiskasten p je Artikel, soweit eindeutig bestimmbar: Name per
 * Aehnlichkeit; Preis = naechster Kasten RECHTS vom Namen mit genau dem bestaetigten Betrag.
 * Artikel, deren Name und Preis in EINEM Kasten stehen, zaehlen nicht (dort gibt es nichts
 * zu paaren).
 */
export function paareAus(kaesten: Kasten[], artikel: Artikel[]): { n: number; p: number }[] {
	const paare: { n: number; p: number }[] = [];
	for (const a of artikel) {
		if (a.totalPriceCents <= 0) continue;
		let n = -1;
		let bestA = NAME_SCHWELLE;
		kaesten.forEach((k, i) => {
			if (!k.box) return;
			const s = aehnlichkeit(a.rawText, k.text);
			if (s >= bestA) {
				bestA = s;
				n = i;
			}
		});
		if (n < 0) continue;
		const nb = kaesten[n].box!;
		if (betraege(kaesten[n].text).includes(a.totalPriceCents)) continue;
		const mn = mitte(nb);
		let p = -1;
		let bestDy = nb[3] * MAX_ABSTAND_HOEHEN;
		kaesten.forEach((k, i) => {
			if (i === n || !k.box || !betraege(k.text).includes(a.totalPriceCents)) return;
			const mk = mitte(k.box);
			if (mk.x <= mn.x) return;
			const dy = Math.abs(mk.y - mn.y);
			if (dy < bestDy) {
				bestDy = dy;
				p = i;
			}
		});
		if (p >= 0) paare.push({ n, p });
	}
	return paare;
}

const zusammen = (r: number[][], a: number, b: number) => r.some((z) => z.includes(a) && z.includes(b));

function eimer(grad: number): string {
	const a = Math.abs(grad);
	return a < 0.5 ? '<0,5°' : a < 1 ? '0,5–1°' : a < 2 ? '1–2°' : a < 3 ? '2–3°' : a < 5 ? '3–5°' : '≥5°';
}

export type ReihenErgebnis = {
	bons: number;
	paare: number;
	/** Name und Preis in einer Reihe, gerechnet wie bisher (Kaesten ohne Ecken). */
	zusammenVorher: number;
	/** Dasselbe mit Ecken, also gerade gerechnet. */
	zusammenNachher: number;
	/** Vorher zusammen, nachher getrennt — das Anti-Ziel. */
	verschlechtert: number;
	/** Bons je Neigungsbereich (aus den Ecken). */
	neigungJeBon: Record<string, number>;
	/** Getrennte Paare vorher/nachher je Neigungsbereich, als „vorher/nachher/paare“. */
	getrenntJeNeigung: Record<string, string>;
};

export function reihenProbe(bons: PruefBon[]): ReihenErgebnis {
	const z: ReihenErgebnis = { bons: 0, paare: 0, zusammenVorher: 0, zusammenNachher: 0, verschlechtert: 0, neigungJeBon: {}, getrenntJeNeigung: {} };
	const jeEimer: Record<string, { vorher: number; nachher: number; paare: number }> = {};
	for (const bon of bons) {
		const paare = paareAus(bon.kaesten, bon.artikel);
		if (paare.length === 0) continue;
		z.bons++;
		const e = eimer((neigungAus(bon.kaesten) * 180) / Math.PI);
		z.neigungJeBon[e] = (z.neigungJeBon[e] ?? 0) + 1;
		const vorher = reihen(bon.kaesten.map(({ text, box }) => ({ text, box })));
		const nachher = reihen(bon.kaesten);
		jeEimer[e] ??= { vorher: 0, nachher: 0, paare: 0 };
		for (const { n, p } of paare) {
			z.paare++;
			jeEimer[e].paare++;
			const v = zusammen(vorher, n, p);
			const h = zusammen(nachher, n, p);
			if (v) z.zusammenVorher++;
			else jeEimer[e].vorher++;
			if (h) z.zusammenNachher++;
			else jeEimer[e].nachher++;
			if (v && !h) z.verschlechtert++;
		}
	}
	for (const [e, v] of Object.entries(jeEimer)) z.getrenntJeNeigung[e] = `${v.vorher}/${v.nachher}/${v.paare}`;
	return z;
}

export type Position = { rawText: string; totalPriceCents: number; lineType: LineType };
export type ModellVergleich = { paare: number; preisFalsch: number; vergessen: number; erfunden: number };

/**
 * Modell gegen bestaetigt, nur Geldzeilen: gierig nach Namensaehnlichkeit (≥ 0,34) gepaart,
 * bestes Paar zuerst. Gepaart mit anderem Betrag → preisFalsch; bestaetigt ohne Partner →
 * vergessen; vom Modell ohne Partner → erfunden.
 */
export function modellVergleich(modell: Position[], bestaetigt: Position[]): ModellVergleich {
	const m = modell.filter((x) => MONETAER.includes(x.lineType));
	const b = bestaetigt.filter((x) => MONETAER.includes(x.lineType));
	const kandidaten: { i: number; j: number; s: number }[] = [];
	m.forEach((x, i) =>
		b.forEach((y, j) => {
			const s = aehnlichkeit(x.rawText, y.rawText);
			if (s >= NAME_SCHWELLE) kandidaten.push({ i, j, s });
		})
	);
	kandidaten.sort((a, c) => c.s - a.s || a.i - c.i || a.j - c.j);
	const mFrei = new Set(m.map((_, i) => i));
	const bFrei = new Set(b.map((_, j) => j));
	const z: ModellVergleich = { paare: 0, preisFalsch: 0, vergessen: 0, erfunden: 0 };
	for (const { i, j } of kandidaten) {
		if (!mFrei.has(i) || !bFrei.has(j)) continue;
		mFrei.delete(i);
		bFrei.delete(j);
		z.paare++;
		if (m[i].totalPriceCents !== b[j].totalPriceCents) z.preisFalsch++;
	}
	z.vergessen = bFrei.size;
	z.erfunden = mFrei.size;
	return z;
}
