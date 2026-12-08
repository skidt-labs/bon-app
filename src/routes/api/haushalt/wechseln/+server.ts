import { error, redirect } from '@sveltejs/kit';
import { SESSION_COOKIE } from '$lib/server/auth/session';
import { haushaltWechseln } from '$lib/server/haushalt/mitglieder';
import type { RequestHandler } from './$types';

/**
 * Aktiven Haushalt dieser Sitzung umstellen (Haushaltswechsler). Formular-POST — SvelteKit
 * prueft den Origin wie bei allen Formularrouten. Danach zur Startseite: die Seite, auf
 * der man stand, zeigte Daten des alten Haushalts.
 */
export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	if (!locals.user) error(401, 'Nicht angemeldet');
	const haushalt = (await request.formData()).get('haushalt');
	if (typeof haushalt !== 'string' || haushalt === '') error(400, 'Welcher Haushalt?');
	const sitzung = cookies.get(SESSION_COOKIE);
	if (!sitzung) error(401, 'Nicht angemeldet');
	if ((await haushaltWechseln(sitzung, locals.user.id, haushalt)) !== 'ok') error(403, 'In diesem Haushalt bist du nicht Mitglied.');
	redirect(303, '/');
};
