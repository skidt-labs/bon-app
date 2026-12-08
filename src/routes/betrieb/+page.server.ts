import { fail } from '@sveltejs/kit';
import { nurBetreiber } from '$lib/server/betrieb/zugang';
import { protokolliere } from '$lib/server/betrieb/protokoll';
import { db } from '$lib/server/db';
import {
	haushalteUebersicht,
	nutzerUebersicht,
	haushaltAnlegen,
	betriebStichwortSetzen,
	betriebEinladungErzeugen,
	haushaltLoeschen,
	HaushaltNichtLeer,
	nutzerSperren,
	nutzerEntsperren,
	SelbstSperrung,
	selbstbedienungLesen,
	selbstbedienungSetzen,
	offeneEinladungen,
	haushaltsName,
	nutzerName
} from '$lib/server/betrieb/verwaltung';
import type { Rolle } from '$lib/server/haushalt/mitglieder';
import type { Actions, PageServerLoad } from './$types';

/** In dieser Reihenfolge stehen die Felder auf der Seite und die Links im Ergebnis. */
const ROLLEN: readonly Rolle[] = ['besitzer', 'verwalter', 'mitglied', 'bon_scanner'];
const MAX_JE_ROLLE = 4;

const STICHWORT_GRUND = {
	ungueltig: 'Stichwort: 2 bis 20 Zeichen, nur a–z, 0–9 und Bindestrich; „privat“ ist reserviert.',
	vergeben: 'Dieses Stichwort hat schon ein anderer Haushalt.'
} as const;

const alsLinks = (url: URL, e: { rolle: Rolle; token: string; laeuftAbAm: Date }[]) =>
	e.map((x) => ({ rolle: x.rolle, link: `${url.origin}/einladung/${x.token}`, laeuftAbAm: x.laeuftAbAm }));

export const load: PageServerLoad = async ({ locals }) => {
	const betreiber = nurBetreiber(locals);
	const [haushalte, nutzer, selbstbedienung, einladungen] = await Promise.all([
		haushalteUebersicht(),
		nutzerUebersicht(),
		selbstbedienungLesen(),
		offeneEinladungen()
	]);
	return { haushalte, nutzer, selbstbedienung, einladungen, ichSelbst: betreiber.id };
};

export const actions: Actions = {
	haushaltAnlegen: async ({ locals, request, url }) => {
		const betreiber = nurBetreiber(locals);
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		if (!name) return fail(400, { grund: 'Der Haushalt braucht einen Namen.' });
		const rollen: Rolle[] = [];
		for (const rolle of ROLLEN) {
			const n = Number(form.get(`anzahl_${rolle}`) ?? 0);
			if (!Number.isInteger(n) || n < 0 || n > MAX_JE_ROLLE) {
				return fail(400, { grund: `Je Rolle 0 bis ${MAX_JE_ROLLE} Einladungen.` });
			}
			for (let i = 0; i < n; i++) rollen.push(rolle);
		}
		const r = await haushaltAnlegen(name, String(form.get('stichwort') ?? ''), rollen, betreiber.id);
		if (typeof r === 'string') return fail(400, { grund: STICHWORT_GRUND[r] });
		await protokolliere(db, {
			userId: betreiber.id,
			aktion: 'haushalt.angelegt',
			ziel: name,
			details: { householdId: r.householdId, einladungen: rollen }
		});
		// Die Links werden EINMAL gezeigt; gespeichert ist nur ihr Hash.
		return { name, links: alsLinks(url, r.einladungen) };
	},

	stichwort: async ({ locals, request }) => {
		const betreiber = nurBetreiber(locals);
		const form = await request.formData();
		const id = String(form.get('householdId') ?? '');
		const stichwort = String(form.get('stichwort') ?? '');
		const r = await betriebStichwortSetzen(id, stichwort);
		if (r !== 'ok') return fail(400, { grund: STICHWORT_GRUND[r] });
		const name = (await haushaltsName(id)) ?? id;
		await protokolliere(db, {
			userId: betreiber.id,
			aktion: 'haushalt.stichwort',
			ziel: name,
			details: { householdId: id, stichwort: stichwort.trim().toLowerCase() || null }
		});
		return { stichwortGesetzt: true };
	},

	einladung: async ({ locals, request, url }) => {
		const betreiber = nurBetreiber(locals);
		const form = await request.formData();
		const id = String(form.get('householdId') ?? '');
		const rolle = String(form.get('rolle') ?? '') as Rolle;
		if (!ROLLEN.includes(rolle)) return fail(400, { grund: 'Unbekannte Rolle.' });
		const name = await haushaltsName(id);
		if (!name) return fail(404, { grund: 'Diesen Haushalt gibt es nicht mehr.' });
		const e = await betriebEinladungErzeugen(id, rolle, betreiber.id);
		await protokolliere(db, { userId: betreiber.id, aktion: 'haushalt.einladung', ziel: name, details: { householdId: id, rolle } });
		return { name, links: alsLinks(url, [e]) };
	},

	haushaltLoeschen: async ({ locals, request }) => {
		const betreiber = nurBetreiber(locals);
		const id = String((await request.formData()).get('householdId') ?? '');
		// Der Name VOR dem Loeschen — danach gibt es ihn nicht mehr.
		const name = (await haushaltsName(id)) ?? id;
		try {
			await haushaltLoeschen(id);
		} catch (err) {
			if (err instanceof HaushaltNichtLeer) {
				return fail(409, {
					grund: 'Der Haushalt ist nicht leer. Erst müssen die Leute darin aufräumen — von hier aus wird nichts gelöscht, was jemandem gehört.'
				});
			}
			throw err;
		}
		await protokolliere(db, { userId: betreiber.id, aktion: 'haushalt.geloescht', ziel: name, details: { householdId: id } });
		return { geloescht: true };
	},

	sperren: async ({ locals, request }) => {
		const betreiber = nurBetreiber(locals);
		const form = await request.formData();
		const id = String(form.get('userId') ?? '');
		const an = form.get('an') === 'ja';
		const name = (await nutzerName(id)) ?? id;
		try {
			if (an) await nutzerSperren(id, betreiber.id);
			else await nutzerEntsperren(id);
		} catch (err) {
			if (err instanceof SelbstSperrung) {
				return fail(400, {
					grund: 'Du kannst dich nicht selbst sperren — danach käme niemand mehr hierher.'
				});
			}
			throw err;
		}
		await protokolliere(db, {
			userId: betreiber.id,
			aktion: an ? 'nutzer.gesperrt' : 'nutzer.entsperrt',
			ziel: name,
			details: { userId: id }
		});
		return { gesperrt: an };
	},

	selbstbedienung: async ({ locals, request }) => {
		const betreiber = nurBetreiber(locals);
		const an = (await request.formData()).get('an') === 'ja';
		await selbstbedienungSetzen(an);
		await protokolliere(db, { userId: betreiber.id, aktion: 'selbstbedienung', ziel: 'Instanz', details: { an } });
		return { selbstbedienung: an };
	}
};
