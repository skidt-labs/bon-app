import { error, json, type Handle } from '@sveltejs/kit';
import { validateSession, SESSION_COOKIE } from '$lib/server/auth/session';
import { kontextAus } from '$lib/server/zugriff/kontext';
import { scannerErlaubt } from '$lib/server/zugriff/scanner';

const NUR_HOCHLADEN = 'Als Bon-Scanner kannst du nur Bons hochladen.';

export const handle: Handle = async ({ event, resolve }) => {
	const sessionId = event.cookies.get(SESSION_COOKIE);
	event.locals.user = sessionId ? await validateSession(sessionId) : null;
	event.locals.zugriff = event.locals.user ? kontextAus(event.locals.user) : null;

	// 0.16.0: Der Bon-Scanner kommt nur an die Erlaubnisliste (zugriff/scanner.ts). Gilt fuer
	// den AKTIVEN Haushalt — wer anderswo mehr darf, wechselt dorthin.
	if (event.locals.zugriff?.rolle === 'bon_scanner' && !scannerErlaubt(event.route.id, event.request.method)) {
		if (event.route.id?.startsWith('/api/')) return json({ message: NUR_HOCHLADEN }, { status: 403 });
		error(403, NUR_HOCHLADEN);
	}
	return resolve(event);
};
