/**
 * Bildunterschrift eines Fotos an den Bot lesen (0.16.0, Entwurf 2026-12-04-haushalte,
 * „Lesen der Bildunterschrift“): Stichwort eines Haushalts waehlt das Ziel, „privat“ stellt
 * den Bon privat. Andere Woerter werden ignoriert — ausser sie sehen einem Stichwort zum
 * Verwechseln aehnlich: ein still im Standardhaushalt gelandeter Bon waere das Schlimmste.
 */

const DATEINAME = /^[^\s]+\.(jpe?g|png|webp|heic|pdf)$/i;

/**
 * Die Unterschrift, wenn es eine gibt. Matrix legt sie in `body`, sobald `filename` gesetzt
 * ist und davon abweicht; ohne Unterschrift steht in `body` nur der Dateiname.
 */
export function beschriftungAus(inhalt: { body?: string; filename?: string }): string | null {
	const body = inhalt.body?.trim();
	if (!body || !inhalt.filename || body === inhalt.filename.trim()) return null;
	if (DATEINAME.test(body)) return null;
	return body;
}

/** Levenshtein-Abstand, abgebrochen ist nicht noetig: Stichwoerter sind hoechstens 20 Zeichen. */
function abstand(a: string, b: string): number {
	let vorher = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const jetzt = [i];
		for (let j = 1; j <= b.length; j++) {
			jetzt[j] = Math.min(vorher[j] + 1, jetzt[j - 1] + 1, vorher[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		vorher = jetzt;
	}
	return vorher[b.length];
}

export type Ziel =
	| { art: 'ok'; householdId: string; privat: boolean }
	| { art: 'unbekannt'; wort: string }
	| { art: 'fremd'; stichwort: string }
	| { art: 'mehrdeutig' };

/**
 * `eigene` in der Reihenfolge, in der der Ruecksprung gelten soll (aelteste zuerst);
 * `alleStichwoerter` die Stichwoerter ALLER Haushalte — fuer 'fremd' und die Aehnlichkeit.
 * Ein fremdes Stichwort wird nicht eingelesen; die Antwort verraet nicht, dass es existiert.
 */
export function zielAusBeschriftung(
	text: string | null,
	eigene: { householdId: string; stichwort: string | null; standard: boolean }[],
	alleStichwoerter: string[]
): Ziel {
	const eigeneWoerter = new Map(eigene.filter((h) => h.stichwort).map((h) => [h.stichwort!, h.householdId]));
	const bekannt = new Set([...alleStichwoerter, ...eigeneWoerter.keys()]);
	let privat = false;
	const kandidaten = new Set<string>();
	let fremd: string | null = null;
	let unbekannt: string | null = null;

	for (const wort of text?.toLowerCase().match(/[a-z0-9äöüß-]+/g) ?? []) {
		if (wort === 'privat') privat = true;
		else if (eigeneWoerter.has(wort)) kandidaten.add(eigeneWoerter.get(wort)!);
		else if (bekannt.has(wort)) fremd ??= wort;
		else if (wort.length >= 4 && [...bekannt].some((s) => abstand(wort, s) <= 2)) unbekannt ??= wort;
	}

	if (fremd) return { art: 'fremd', stichwort: fremd };
	if (unbekannt) return { art: 'unbekannt', wort: unbekannt };
	if (kandidaten.size > 1) return { art: 'mehrdeutig' };
	const householdId = kandidaten.size === 1 ? [...kandidaten][0] : (eigene.find((h) => h.standard) ?? eigene[0]).householdId;
	return { art: 'ok', householdId, privat };
}
