import { error, redirect } from '@sveltejs/kit';
import { standardSetzen } from '$lib/server/haushalt/mitglieder';
import type { RequestHandler } from './$types';

/** Standardhaushalt festlegen — gilt fuer neue Anmeldungen und den Bot ohne Stichwort. */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) error(401, 'Nicht angemeldet');
	const haushalt = (await request.formData()).get('haushalt');
	if (typeof haushalt !== 'string' || haushalt === '') error(400, 'Welcher Haushalt?');
	if ((await standardSetzen(locals.user.id, haushalt)) !== 'ok') error(403, 'In diesem Haushalt bist du nicht Mitglied.');
	redirect(303, '/settings/household');
};
