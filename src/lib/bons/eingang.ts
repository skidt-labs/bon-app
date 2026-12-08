import { formatCents } from '$lib/money';

/**
 * R2a (Entwurf 2026-12-07-haushalte-r2a, „Eingang“): die Zeile, die das Ziel im Posteingang
 * sieht — `Von Wolfenkamp (Markus) · Lidl · 05.12. · 2 Positionen · 3,48 €`. Rein, damit Server
 * und Karte dieselbe Zeile schreiben; Fehlendes faellt weg statt „null“ zu zeigen.
 */
export type EingangsKopf = {
	vonHaushalt: string;
	vonPerson: string | null;
	geschaeft: string | null;
	datum: Date | string | null;
	positionen: number;
	cents: number;
};

function tagMonat(datum: Date | string): string {
	const d = datum instanceof Date ? datum : new Date(datum);
	return d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' });
}

export function eingangsHerkunft(e: Pick<EingangsKopf, 'vonHaushalt' | 'vonPerson'>): string {
	return e.vonPerson ? `Von ${e.vonHaushalt} (${e.vonPerson})` : `Von ${e.vonHaushalt}`;
}

export function eingangsZeile(e: EingangsKopf): string {
	return [
		eingangsHerkunft(e),
		e.geschaeft,
		e.datum ? tagMonat(e.datum) : null,
		`${e.positionen} ${e.positionen === 1 ? 'Position' : 'Positionen'}`,
		`${formatCents(e.cents)} €`
	]
		.filter(Boolean)
		.join(' · ');
}
