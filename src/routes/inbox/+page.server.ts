import { redirect } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { filterAusQuery, listeLaden } from '$lib/server/bons/liste';
import { eingangLaden } from '$lib/server/zuordnung/eingangsliste';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import type { PageServerLoad } from './$types';

/**
 * Der Posteingang: dieselbe Liste wie /receipts, Vorfilter "braucht dich", alle Monate.
 * R2a: darueber „Von anderen Haushalten“ — offene und neue Ziel-Bons (zuordnung/eingangsliste.ts).
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(302, '/auth/login');
	const k = locals.zugriff!;
	const { filter, hinweise } = filterAusQuery(url.searchParams, { status: 'brauchtDich', monat: null });
	const [{ bons, zaehler }, eingang] = await Promise.all([listeLaden(db, k, filter), eingangLaden(db, k)]);
	return { bons, zaehler, filter, hinweise, eingang, darfEntscheiden: darf(k, 'eingangEntscheiden') };
};
