import { json, error } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { sofortLoeschen } from '$lib/server/bons/sofortLoeschen';
import type { RequestHandler } from './$types';

/** „Neu fotografieren“ / „Verwerfen“ direkt nach dem Hochladen — siehe bons/sofortLoeschen.ts. */
export const POST: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401, 'Nicht angemeldet');
	const r = await sofortLoeschen(db, locals.zugriff!, params.id);
	if (!r.ok) error(r.status, r.meldung);
	return json({ ok: true });
};
