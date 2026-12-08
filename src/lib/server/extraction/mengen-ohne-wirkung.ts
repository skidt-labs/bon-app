/**
 * Mengen, die das Modell erfindet (Erkennung optimieren, 08.12.2026). Gemessen am Prüfsatz:
 * „5 × 2,69 = 2,69“ — die Menge hat keine Wirkung auf den Betrag, also ist sie keine. Und
 * Packungsangaben im Namen („9X0,5L“, „Avocado 2er“, „MINI ROMANA 2 STÜCK“) als Menge gelesen.
 *
 * Der Betrag wird nie angefasst — nur Menge (und bei der Namensregel der Einzelpreis, der aus
 * der Packungsangabe stammt). Deshalb keine Warnung: an Geld und Summe ändert sich nichts.
 */
type Position = { rawText: string; quantity: string | null; unitPriceCents: number | null; totalPriceCents: number; lineType: string };

/** Toleranz für Rundung bei Menge × Einzelpreis (z. B. 3 × 0,33 = 0,99 statt 1,00). */
const TOLERANZ_CENT = 1;

const ganzeZahl = (q: string | null) => (q !== null && /^\s*\d+\s*$/.test(q) ? Number(q) : null);

function packungImNamen(name: string, menge: number): boolean {
	const m = String(menge);
	return new RegExp(
		`(?<![\\d.,])${m}\\s*(?:[x×*]\\s*\\d+(?:[.,]\\d+)?\\s*(?:l|ml|cl|g|kg)\\b|er\\b|st(?:k|ü?ck|ueck)\\b)`,
		'i'
	).test(name);
}

export function mengenOhneWirkung<T extends Position>(items: T[]): { items: T[]; warnungen: string[] } {
	return {
		items: items.map((i) => {
			if (i.lineType !== 'article') return i;
			const menge = ganzeZahl(i.quantity);
			if (menge === null || menge <= 1 || i.unitPriceCents === null) return i;
			if (i.unitPriceCents === i.totalPriceCents) return { ...i, quantity: null };
			const passt = Math.abs(menge * i.unitPriceCents - i.totalPriceCents) <= TOLERANZ_CENT;
			if (!passt && packungImNamen(i.rawText, menge)) return { ...i, quantity: null, unitPriceCents: null };
			return i;
		}),
		warnungen: []
	};
}
