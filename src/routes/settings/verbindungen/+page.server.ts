import { error, fail, redirect } from '@sveltejs/kit';
import {
	verbindungAnfragen,
	verbindungAnnehmen,
	verbindungAblehnen,
	verbindungEinstellen,
	verbindungTrennen,
	verbindungenLaden,
	offeneEingaengeZwischen,
	type EingangsModus
} from '$lib/server/zuordnung/verbindungen';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import type { Actions, PageServerLoad } from './$types';

/**
 * R2a: Verbindungen zu anderen Haushalten (Entwurf 2026-12-07-haushalte-r2a, „Verbinden“).
 * Eigene Seite, nicht /settings/household: die gibt der Bon-Scanner-Waechter ganz frei, diese
 * nicht (zugriff/scanner.ts). Nur Besitzer und Verwalter (`verbinden`).
 */
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(302, '/auth/login');
	const k = locals.zugriff!;
	try {
		const verbindungen = await verbindungenLaden(k);
		// Fuer die Rueckfrage beim Trennen: offene Eingaenge, die dabei zurueckgezogen werden.
		const offen = Object.fromEntries(
			await Promise.all(verbindungen.filter((v) => v.status === 'verbunden').map(async (v) => [v.id, await offeneEingaengeZwischen(k, v.id)] as const))
		);
		return { verbindungen, offen, haushaltId: k.haushaltId };
	} catch (err) {
		if (err instanceof KeineBerechtigung) error(403, err.message);
		throw err;
	}
};

const MODI: readonly EingangsModus[] = ['direkt', 'fragen'];
const istModus = (w: FormDataEntryValue | null): w is EingangsModus => typeof w === 'string' && (MODI as readonly string[]).includes(w);

/** Wie /settings/household (Abschlusspruefung I2): nur fuer den Haushalt, fuer den die Seite gebaut wurde. */
async function formular(locals: App.Locals, request: Request) {
	if (!locals.zugriff) return { fehler: fail(401, { grund: 'nicht-angemeldet' }) } as const;
	const form = await request.formData();
	if (form.get('haushalt') !== locals.zugriff.haushaltId) return { fehler: fail(409, { grund: 'gewechselt' }) } as const;
	const id = form.get('verbindungId');
	return { k: locals.zugriff, form, verbindungId: typeof id === 'string' ? id : '' } as const;
}

async function ausfuehren<T>(f: () => Promise<T>) {
	try {
		return { ergebnis: await f() } as const;
	} catch (err) {
		if (err instanceof KeineBerechtigung) return { fehler: fail(403, { grund: 'keine-berechtigung' }) } as const;
		throw err;
	}
}

export const actions: Actions = {
	anfragen: async ({ locals, request }) => {
		const f = await formular(locals, request);
		if ('fehler' in f) return f.fehler;
		const stichwort = f.form.get('stichwort');
		const eingang = f.form.get('eingang');
		if (typeof stichwort !== 'string' || !istModus(eingang)) return fail(400, { grund: 'eingabe' });
		const r = await ausfuehren(() => verbindungAnfragen(f.k, stichwort, eingang, f.form.get('preise') === 'ja'));
		if ('fehler' in r) return r.fehler;
		return r.ergebnis === 'ok' ? { angefragt: true } : fail(400, { grund: r.ergebnis });
	},

	annehmen: async ({ locals, request }) => {
		const f = await formular(locals, request);
		if ('fehler' in f) return f.fehler;
		const eingang = f.form.get('eingang');
		if (!istModus(eingang)) return fail(400, { grund: 'eingabe' });
		const r = await ausfuehren(() => verbindungAnnehmen(f.k, f.verbindungId, eingang, f.form.get('preise') === 'ja'));
		if ('fehler' in r) return r.fehler;
		return r.ergebnis === 'ok' ? { angenommen: true } : fail(404, { grund: 'unbekannt-verbindung' });
	},

	ablehnen: async ({ locals, request }) => {
		const f = await formular(locals, request);
		if ('fehler' in f) return f.fehler;
		const r = await ausfuehren(() => verbindungAblehnen(f.k, f.verbindungId));
		if ('fehler' in r) return r.fehler;
		return r.ergebnis === 'ok' ? { abgelehnt: true } : fail(404, { grund: 'unbekannt-verbindung' });
	},

	einstellen: async ({ locals, request }) => {
		const f = await formular(locals, request);
		if ('fehler' in f) return f.fehler;
		const eingang = f.form.get('eingang');
		if (!istModus(eingang)) return fail(400, { grund: 'eingabe' });
		const r = await ausfuehren(() => verbindungEinstellen(f.k, f.verbindungId, eingang, f.form.get('preise') === 'ja'));
		if ('fehler' in r) return r.fehler;
		return r.ergebnis === 'ok' ? { eingestellt: true } : fail(404, { grund: 'unbekannt-verbindung' });
	},

	trennen: async ({ locals, request }) => {
		const f = await formular(locals, request);
		if ('fehler' in f) return f.fehler;
		const r = await ausfuehren(() => verbindungTrennen(f.k, f.verbindungId));
		if ('fehler' in r) return r.fehler;
		return r.ergebnis === 'ok' ? { getrennt: true } : fail(404, { grund: 'unbekannt-verbindung' });
	}
};
