import { error, redirect } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { bonLaden } from '$lib/server/bons/liste';
import { hatBild, vergleichBon, vorschlaege } from '$lib/server/bons/vergleich';
import type { PageServerLoad } from './$types';

/** Auswahl „Mit anderem Bon vergleichen": Vorschlaege aus den sichtbaren Bons, Suche ueber `?suche=`. */
export const load: PageServerLoad = async ({ params, url, locals }) => {
	if (!locals.user) redirect(302, '/auth/login');
	const k = locals.zugriff!;
	const bon = await bonLaden(db, k, params.id);
	if (!bon) error(404, 'Bon nicht gefunden');
	// R2a: ein Ziel-Bon hat kein Bild — nichts zu vergleichen.
	if (!hatBild(bon)) error(404, 'Dieser Bon hat kein Bild');
	const suche = url.searchParams.get('suche') ?? '';
	const [dieser, liste] = await Promise.all([vergleichBon(db, k, bon), vorschlaege(db, k, bon.id, suche || undefined)]);
	return { bon: dieser, vorschlaege: liste, suche };
};
