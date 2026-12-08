import { normalisiereHaendler } from '$lib/server/merchants';

/**
 * Händlernamen an die bekannten Händler des Haushalts angleichen (Erkennung optimieren,
 * 08.12.2026). Gemessen am Prüfsatz: 15 von 42 gelesenen Händlernamen wichen vom bestätigten
 * ab — zusammengeklebt („MusterladenNord“), verlesen, Rechtsform angehängt („BEISPIELMARKTGMBH“).
 * Jeder davon würde ein neuer Händler.
 *
 * Angeglichen wird nur, was eindeutig ist: ohne Leerzeichen gleich, oder höchstens zwei
 * Zeichen verlesen bei einem Namen ab zehn Zeichen, und kein zweiter bekannter Name ist
 * genauso nah. Kurze, zerstörte Logos („DI“ für LIDL) bleiben, wie sie sind — die sortiert
 * ein Mensch (Regel B verlangt einen bekannten Händler, siehe `haendlerBekannt`). Eine Angleichung
 * nur über den Abstand meldet die Nachbearbeitung als Prüfgrund: „Musterladen West“ und
 * „Musterladen Ost“ können zwei Läden sein.
 */
const MAX_ABSTAND = 2;
const MIN_LAENGE_FUER_ABSTAND = 10;

/** Ohne Leerzeichen, und angeklebte Rechtsformen am Ende ab („PENNY-MARKTGMBH“) — als eigenes
 * Wort entfernt sie schon normalisiereHaendler. */
const kompakt = (name: string) =>
	normalisiereHaendler(name)
		.replace(/\s+/g, '')
		.replace(/(?:gmbh|cokg|kg)+$/, '');

function abstand(a: string, b: string): number {
	const zeile = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let vorher = zeile[0];
		zeile[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const merk = zeile[j];
			zeile[j] = Math.min(zeile[j] + 1, zeile[j - 1] + 1, vorher + (a[i - 1] === b[j - 1] ? 0 : 1));
			vorher = merk;
		}
	}
	return zeile[b.length];
}

export function haendlerBekannt(name: string | null, bekannte: string[]): boolean {
	if (!name) return false;
	const n = normalisiereHaendler(name);
	return n !== '' && bekannte.some((b) => normalisiereHaendler(b) === n);
}

/** Wie angeglichen wurde: `kompakt` = nur Leerzeichen/Rechtsform verschieden (sicher), `nah` = bis zu
 * zwei Zeichen verschieden (könnte ein anderer Laden sein — die Nachbearbeitung meldet es). */
export type Angleichung = { name: string | null; art: 'kompakt' | 'nah' | null };

const ziffern = (s: string) => s.replace(/\D/g, '');

export function haendlerAngleichung(name: string | null, bekannte: string[]): Angleichung {
	const bleibt = { name, art: null };
	if (!name || haendlerBekannt(name, bekannte)) return bleibt;
	const k = kompakt(name);
	if (k === '') return bleibt;
	const kandidaten = [...new Set(bekannte)].map((b) => ({ b, k: kompakt(b) })).filter((x) => x.k !== '');
	const gleich = kandidaten.filter((x) => x.k === k);
	if (gleich.length > 0) return new Set(gleich.map((x) => x.k)).size === 1 ? { name: gleich[0].b, art: 'kompakt' } : bleibt;
	const nah = kandidaten
		.filter((x) => x.k.length >= MIN_LAENGE_FUER_ABSTAND)
		// Andere Ziffern heißen andere Filiale („Filiale 4711“ / „4712“) — nie angleichen. Hat nur
		// eine Seite Ziffern, ist es eher ein verlesener Buchstabe („0uster“).
		.filter((x) => ziffern(x.k) === '' || ziffern(k) === '' || ziffern(x.k) === ziffern(k))
		.map((x) => ({ ...x, d: abstand(k, x.k) }))
		.filter((x) => x.d <= MAX_ABSTAND)
		.sort((a, b) => a.d - b.d);
	if (nah.length === 0) return bleibt;
	if (nah.length > 1 && nah[1].d === nah[0].d && nah[1].k !== nah[0].k) return bleibt;
	return { name: nah[0].b, art: 'nah' };
}

export function haendlerAngleichen(name: string | null, bekannte: string[]): string | null {
	return haendlerAngleichung(name, bekannte).name;
}
