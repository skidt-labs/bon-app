import { error, json } from '@sveltejs/kit';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';

/**
 * R2a: gemeinsame Antwort der drei Eingangs-Wege (annehmen, ablehnen, zuruecknehmen).
 * ok → 200 `{ ergebnis }`; ohne Faehigkeit 403; unbekannt 404; sonst 409 mit Meldung.
 */
const MELDUNG: Record<string, string> = {
	'schon-entschieden': 'Darüber hat schon jemand entschieden. Bitte die Seite neu laden.',
	eigenstaendig: 'Der Bon des anderen Haushalts ist gelöscht — dieser Bon gehört jetzt ganz euch.',
	angefasst: 'Der andere Haushalt hat das schon angenommen oder geändert — zurückgeben kann es jetzt nur er.'
};

export async function eingangsAntwort(locals: App.Locals, f: (k: NonNullable<App.Locals['zugriff']>) => Promise<string>): Promise<Response> {
	if (!locals.user || !locals.zugriff) error(401, 'Nicht angemeldet');
	let ergebnis: string;
	try {
		ergebnis = await f(locals.zugriff);
	} catch (err) {
		if (err instanceof KeineBerechtigung) error(403, err.message);
		throw err;
	}
	if (ergebnis === 'ok') return json({ ergebnis });
	if (ergebnis === 'unbekannt') error(404, 'Diese Zuordnung gibt es nicht (mehr).');
	error(409, { message: MELDUNG[ergebnis] ?? 'Das geht gerade nicht. Bitte die Seite neu laden.', ergebnis });
}
