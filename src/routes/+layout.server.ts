import { db } from '$lib/server/db';
import { zaehlerLaden } from '$lib/server/bons/liste';
import { mitgliedschaftenLaden } from '$lib/server/haushalt/mitglieder';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import type { LayoutServerLoad } from './$types';

/**
 * Was das Geruest auf jeder Seite braucht: wer angemeldet ist, welcher Haushalt aktiv ist
 * (seit 0.16.0 samt aller Haushalte fuer den Wechsler und der Rolle dort), und wie viele
 * Bons auf einen Menschen warten (der Zaehler an "Posteingang").
 */
export const load: LayoutServerLoad = async ({ locals }) => {
	if (!locals.user || !locals.zugriff) {
		return { user: null, haushalt: null, haushalte: [], haushaltId: null, rolle: null, darf: { pruefen: false, auswerten: false, verbinden: false }, zaehler: { posteingang: 0 } };
	}
	const k = locals.zugriff;
	const pruefen = darf(k, 'bonsPruefen');
	// Der Bon-Scanner prueft nicht — ein Zaehler „braucht dich“ waere fuer ihn ein Versprechen,
	// das er nicht einloesen kann (und zaehlte nur seine eigenen Bons).
	const [mitgliedschaften, zaehler] = await Promise.all([
		mitgliedschaftenLaden(locals.user.id),
		pruefen ? zaehlerLaden(db, k).then((z) => z.posteingang) : Promise.resolve(0)
	]);
	return {
		user: locals.user,
		haushalt: mitgliedschaften.find((m) => m.householdId === k.haushaltId)?.name ?? 'Haushalt',
		haushalte: mitgliedschaften.map((m) => ({ id: m.householdId, name: m.name })),
		haushaltId: k.haushaltId,
		rolle: k.rolle,
		darf: { pruefen, auswerten: darf(k, 'auswertungenSehen'), verbinden: darf(k, 'verbinden') },
		zaehler: { posteingang: zaehler }
	};
};
