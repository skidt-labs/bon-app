import { redirect } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { startseiteLaden } from '$lib/server/dashboard/laden';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(302, '/auth/login');
	// 0.16.0: Die Startseite zeigt Zahlen des Haushalts — der Bon-Scanner laedt nur hoch.
	if (locals.zugriff!.rolle === 'bon_scanner') redirect(302, '/scan');
	return startseiteLaden(db, locals.zugriff!);
};
