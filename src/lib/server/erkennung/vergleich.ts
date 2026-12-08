import { MONETAER, type LineType } from '$lib/bons/zeilenarten';
import { normalisiereHaendler } from '$lib/server/merchants';
import { normalisiereRohtext } from '$lib/server/kategorien/normalisieren';
import { AUTO_GRUENDE, type AutoGrund } from '$lib/server/bons/autoBestaetigen';

/**
 * Messlauf (Entwurf 2026-12-07-erkennung-optimieren, §2): was die Erkennung heute aus einem
 * Bon machen würde, gegen das, was ein Mensch bestätigt hat. Rein, und der Bericht trägt
 * NUR Zahlen — er darf gefahrlos im Terminal und im Ledger stehen.
 */
export type Wahrheit = {
	totalGrossCents: number | null;
	purchasedAt: Date | null;
	merchantNameRaw: string | null;
	items: { lineType: LineType; rawText: string; totalPriceCents: number; quantity: string | null; categoryId: string | null }[];
};
export type Ergebnis = Wahrheit & { items: (Wahrheit['items'][number] & { confidence: number | null })[] };

export type Vergleich = {
	kopfGleich: boolean;
	summeGleich: boolean;
	tagGleich: boolean;
	haendlerGleich: boolean;
	geldGleich: boolean;
	zeilen: { gleich: number; preisFalsch: number; mengeFalsch: number; fehlt: number; zuViel: number };
	kategorieAbweichend: { gleicherHaendler: number; andererHaendler: number };
};

const tag = (d: Date | null) => (d === null ? null : d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }));
const haendler = (n: string | null) => (n === null ? '' : normalisiereHaendler(n));
const menge = (q: string | null) => (q === null ? null : Number(q.replace(',', '.')));
const geld = (items: Wahrheit['items']) =>
	items
		.filter((i) => MONETAER.includes(i.lineType))
		.map((i) => `${i.lineType}:${i.totalPriceCents}`)
		.sort();

export function vergleiche(ergebnis: Ergebnis, wahr: Wahrheit): Vergleich {
	const summeGleich = ergebnis.totalGrossCents === wahr.totalGrossCents;
	const tagGleich = tag(ergebnis.purchasedAt) === tag(wahr.purchasedAt);
	const haendlerGleich = haendler(ergebnis.merchantNameRaw) === haendler(wahr.merchantNameRaw);
	const kopfGleich = summeGleich && tagGleich && haendlerGleich;
	const a = geld(ergebnis.items);
	const b = geld(wahr.items);
	const geldGleich = a.length === b.length && a.every((x, i) => x === b[i]);

	// Paaren wie lernprobe.ts: in Bon-Reihenfolge, gleicher normalisierter Text, beide Geldzeilen,
	// jede bestätigte Zeile nur einmal.
	const zeilen = { gleich: 0, preisFalsch: 0, mengeFalsch: 0, fehlt: 0, zuViel: 0 };
	const kategorieAbweichend = { gleicherHaendler: 0, andererHaendler: 0 };
	const vergeben = new Set<number>();
	const wahrGeld = wahr.items.map((w, i) => ({ w, i })).filter(({ w }) => MONETAER.includes(w.lineType));
	for (const e of ergebnis.items) {
		if (!MONETAER.includes(e.lineType)) continue;
		const schluessel = normalisiereRohtext(e.rawText);
		const paar = wahrGeld.find(({ w, i }) => !vergeben.has(i) && normalisiereRohtext(w.rawText) === schluessel);
		if (!paar) {
			zeilen.zuViel++;
			continue;
		}
		vergeben.add(paar.i);
		if (e.totalPriceCents === paar.w.totalPriceCents) zeilen.gleich++;
		else zeilen.preisFalsch++;
		const mE = menge(e.quantity);
		const mW = menge(paar.w.quantity);
		if (mE !== null && mE > 1 && (mW === null || mW === 1)) zeilen.mengeFalsch++;
		// Nur Regel-Kategorien zählen (Konfidenz 100 = gleicher Händler, 60 = anderer).
		if (e.lineType === 'article' && e.categoryId !== paar.w.categoryId) {
			if (e.confidence === 100) kategorieAbweichend.gleicherHaendler++;
			else if (e.confidence === 60) kategorieAbweichend.andererHaendler++;
		}
	}
	zeilen.fehlt = wahrGeld.filter(({ i }) => !vergeben.has(i)).length;
	return { kopfGleich, summeGleich, tagGleich, haendlerGleich, geldGleich, zeilen, kategorieAbweichend };
}

/** Ein Bon im Messlauf. `brauchbar: false` = Vorprüfung nicht bestanden, kein Modellaufruf. */
export type BonMessung =
	| { brauchbar: false; sekunden: number }
	| { brauchbar: true; modellFehler: true; sekunden: number }
	| {
			brauchbar: true;
			modellFehler?: false;
			problems: string[];
			auto: { ok: true } | { ok: false; grund: AutoGrund };
			vergleich: Vergleich;
			sekunden: number;
	  };

/** Nur Zahlenfelder — nie Texte, Beträge, Händler oder Ids von Bons (Review Focus 5). */
export type MessBericht = {
	bons: number;
	vorpruefungBestanden: number;
	summeGetroffen: number;
	allePruefungen: number;
	autoBestaetigbar: number;
	falschDurchgewunken: number;
	/** Regel B scheitert höchstens an den Kategorien, aber Kopf oder Geld falsch — ginge mit sicheren Kategorien durch. */
	pruefungenOkAberFalsch: number;
	kopfFalsch: number;
	tagFalsch: number;
	haendlerFalsch: number;
	zeilenGleich: number;
	preisFalsch: number;
	mengeFalsch: number;
	fehlt: number;
	zuViel: number;
	kategorieAbweichend100: number;
	kategorieAbweichend60: number;
	sekundenJeBon: number;
	gruende: Record<string, number>;
	autoGruende: Record<AutoGrund, number>;
};

/** Problem-Codes sind snake_case; alles andere ist eine Freitext-Warnung und wird nur gezählt. */
const CODE = /^[a-z0-9_]+$/;

export function messBericht(messungen: BonMessung[]): MessBericht {
	const b: MessBericht = {
		bons: messungen.length,
		vorpruefungBestanden: 0,
		summeGetroffen: 0,
		allePruefungen: 0,
		autoBestaetigbar: 0,
		falschDurchgewunken: 0,
		pruefungenOkAberFalsch: 0,
		kopfFalsch: 0,
		tagFalsch: 0,
		haendlerFalsch: 0,
		zeilenGleich: 0,
		preisFalsch: 0,
		mengeFalsch: 0,
		fehlt: 0,
		zuViel: 0,
		kategorieAbweichend100: 0,
		kategorieAbweichend60: 0,
		sekundenJeBon: 0,
		gruende: {},
		autoGruende: Object.fromEntries(AUTO_GRUENDE.map((g) => [g, 0])) as Record<AutoGrund, number>
	};
	const zaehle = (g: string) => (b.gruende[g] = (b.gruende[g] ?? 0) + 1);
	let sekunden = 0;
	for (const m of messungen) {
		sekunden += m.sekunden;
		if (!m.brauchbar) continue;
		b.vorpruefungBestanden++;
		if (m.modellFehler) {
			zaehle('modell_fehler');
			continue;
		}
		const v = m.vergleich;
		if (v.summeGleich) b.summeGetroffen++;
		if (!v.kopfGleich) b.kopfFalsch++;
		if (!v.tagGleich) b.tagFalsch++;
		if (!v.haendlerGleich) b.haendlerFalsch++;
		if (m.problems.length === 0) b.allePruefungen++;
		// Was mit sicheren Kategorien durchginge: B bestanden oder nur an den Kategorien gescheitert.
		const nurKategorie = m.auto.ok || m.auto.grund === 'kategorie';
		if (nurKategorie && (!v.kopfGleich || !v.geldGleich)) b.pruefungenOkAberFalsch++;
		for (const p of new Set(m.problems.map((p) => (CODE.test(p) ? p : 'warnung')))) zaehle(p);
		b.zeilenGleich += v.zeilen.gleich;
		b.preisFalsch += v.zeilen.preisFalsch;
		b.mengeFalsch += v.zeilen.mengeFalsch;
		b.fehlt += v.zeilen.fehlt;
		b.zuViel += v.zeilen.zuViel;
		if (m.auto.ok) {
			b.autoBestaetigbar++;
			if (!v.kopfGleich || !v.geldGleich) b.falschDurchgewunken++;
			b.kategorieAbweichend100 += v.kategorieAbweichend.gleicherHaendler;
			b.kategorieAbweichend60 += v.kategorieAbweichend.andererHaendler;
		} else {
			b.autoGruende[m.auto.grund]++;
		}
	}
	b.sekundenJeBon = messungen.length === 0 ? 0 : Math.round((sekunden / messungen.length) * 10) / 10;
	return b;
}
