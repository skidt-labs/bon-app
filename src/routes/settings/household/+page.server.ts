import { redirect, fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { households, rolle as rolleEnum } from '$lib/server/db/schema';
import { mitgliederMitZaehlung } from '$lib/server/household';
import { mitgliederEinesHaushalts, mitgliedschaftenLaden, type Rolle } from '$lib/server/haushalt/mitglieder';
import {
	einladungErzeugen,
	rolleSetzen,
	mitgliedEntfernen,
	Schutzregel,
	MitgliedNichtGefunden,
	entfernenVorschau,
	haushaltIstLeer
} from '$lib/server/haushalt/einladungen';
import { austreten, haushaltUmbenennen, stichwortSetzen, autoBestaetigenSetzen, haushaltLoeschenWennLeer } from '$lib/server/haushalt/haushalt';
import { darf, darfRolleVergeben, KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';
import { VERSION } from '$lib/server/version';
import type { Actions, PageServerLoad } from './$types';

const ROLLEN: readonly Rolle[] = rolleEnum.enumValues;
type Vorschau = Awaited<ReturnType<typeof entfernenVorschau>>;

function istRolle(wert: FormDataEntryValue | null): wert is Rolle {
	return typeof wert === 'string' && (ROLLEN as readonly string[]).includes(wert);
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(302, '/auth/login');

	// Mandantentrennung: ausschliesslich der aktive Haushalt aus dem Zugriffskontext — nie
	// ein Parameter aus der URL, sonst koennte ein Nutzer fremde Haushalte erfragen.
	const k = locals.zugriff!;
	const { haushaltId } = k;
	const haushalte = await mitgliedschaftenLaden(locals.user.id);
	const vergebbar = ROLLEN.filter((r) => darfRolleVergeben(k, r));

	// Der Bon-Scanner sieht nur „Meine Haushalte“ — wer sonst im Haushalt ist und wie viele
	// Bons jeder hat, geht ihn nichts an (Entwurf, Rollen).
	if (k.rolle === 'bon_scanner') {
		return { household: null, members: [], haushalte, vergebbar, nurHaushalte: true, ichId: k.nutzerId, meineRolle: k.rolle, darfEinstellen: false, darfAutoBestaetigen: false, darfLoeschen: false, leer: false, vorschau: {} as Record<string, Vorschau>, meineVorschau: null, version: VERSION };
	}

	const [[household], grunddaten, rollen] = await Promise.all([
		db.select().from(households).where(eq(households.id, haushaltId)),
		mitgliederMitZaehlung(haushaltId),
		mitgliederEinesHaushalts(haushaltId)
	]);

	const rolleVon = new Map(rollen.map((r) => [r.userId, r.rolle]));
	const members = grunddaten.map((m) => ({ ...m, rolle: rolleVon.get(m.id) ?? ('mitglied' as Rolle) }));

	/*
	 * Die Loeschzahlen gehoeren VOR den Klick, nicht in den Commit (Befund R21):
	 * `mitgliedEntfernen` und `austreten` loeschen die privaten Bons samt Fotos und die
	 * privaten Toepfe. Fuer andere nur geladen, wo man entfernen darf — die Zahlen sagen
	 * etwas ueber PRIVATE Bestaende anderer aus.
	 */
	const vorschau = Object.fromEntries(
		await Promise.all(
			members
				.filter((m) => m.id !== k.nutzerId && vergebbar.includes(m.rolle))
				.map(async (m) => [m.id, await entfernenVorschau(k, m.id)] as const)
		)
	);
	const meineVorschau = await entfernenVorschau(k, k.nutzerId);
	const darfLoeschen = darf(k, 'haushaltLoeschen');
	// Den einzigen Haushalt bietet die Seite nicht zum Loeschen an: danach gaebe es keine
	// Sitzung mehr (validateSession braucht eine Mitgliedschaft).
	const leer = darfLoeschen && haushalte.length > 1 && (await haushaltIstLeer(db, haushaltId, k.nutzerId));

	return {
		household,
		members,
		haushalte,
		vergebbar,
		nurHaushalte: false,
		ichId: k.nutzerId,
		meineRolle: k.rolle,
		darfEinstellen: darf(k, 'haushaltEinstellen'),
		darfAutoBestaetigen: darf(k, 'geteiltesVerwalten'),
		darfLoeschen,
		leer,
		vorschau,
		meineVorschau,
		version: VERSION
	};
};

/** Die bekannten Ausgaenge der Haushaltsfunktionen als Meldung statt 500. */
function ausFehler(err: unknown) {
	if (err instanceof KeineBerechtigung) return fail(403, { grund: 'keine-berechtigung' });
	if (err instanceof Schutzregel) return fail(400, { grund: err.grund });
	if (err instanceof MitgliedNichtGefunden) return fail(404, { grund: 'unbekanntes-mitglied' });
	throw err;
}

/**
 * Abschlusspruefung I2: der aktive Haushalt haengt an der Sitzung (je Browser), die Seite
 * zeigt den von ihrem Ladezeitpunkt. Jedes Formular traegt deshalb `haushalt` — den, fuer den
 * es gebaut wurde —, und nur wenn er noch der aktive ist, laeuft die Aktion. Sonst haette ein
 * Wechsel in einem anderen Tab das alte Formular auf den NEUEN Haushalt umgelenkt (Einladung
 * mit Besitzerrechten fuer den falschen Haushalt, Austreten aus dem falschen).
 */
async function formularFuerAngezeigten(locals: App.Locals, request: Request) {
	if (!locals.zugriff) return { fehler: fail(401, { grund: 'Nicht angemeldet' }) } as const;
	const form = await request.formData();
	if (form.get('haushalt') !== locals.zugriff.haushaltId) return { fehler: fail(409, { grund: 'gewechselt' }) } as const;
	return { k: locals.zugriff, form } as const;
}

export const actions: Actions = {
	einladen: async ({ locals, request, url }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const rolle = f.form.get('rolle');
		if (!istRolle(rolle)) return fail(400, { grund: 'Ungueltige Rolle' });
		try {
			const { token, laeuftAbAm } = await einladungErzeugen(f.k, rolle);
			// Der Klartext verlaesst diese Aktion genau einmal und wird nirgends gespeichert.
			return { link: `${url.origin}/einladung/${token}`, laeuftAbAm, eingeladenAls: rolle };
		} catch (err) {
			return ausFehler(err);
		}
	},

	rolle: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const zielUserId = f.form.get('zielUserId');
		const rolle = f.form.get('rolle');
		if (typeof zielUserId !== 'string' || !istRolle(rolle)) return fail(400, { grund: 'Ungueltige Eingabe' });
		try {
			await rolleSetzen(f.k, zielUserId, rolle);
		} catch (err) {
			return ausFehler(err);
		}
		return { geaendert: true };
	},

	entfernen: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const zielUserId = f.form.get('zielUserId');
		if (typeof zielUserId !== 'string') return fail(400, { grund: 'Ungueltige Eingabe' });
		if (zielUserId === f.k.nutzerId) return fail(400, { grund: 'selbst' });
		try {
			await mitgliedEntfernen(f.k, zielUserId);
		} catch (err) {
			return ausFehler(err);
		}
		return { entfernt: true };
	},

	austreten: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const r = await austreten(f.k);
		if (r !== 'ok') return fail(400, { grund: r });
		// Die Sitzung faellt beim naechsten Aufruf von selbst auf den Standardhaushalt zurueck.
		redirect(303, '/');
	},

	umbenennen: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const name = f.form.get('name');
		try {
			const r = await haushaltUmbenennen(f.k, typeof name === 'string' ? name : '');
			return r === 'ok' ? { umbenannt: true } : fail(400, { grund: 'name-ungueltig' });
		} catch (err) {
			return ausFehler(err);
		}
	},

	stichwort: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const wort = f.form.get('stichwort');
		try {
			const r = await stichwortSetzen(f.k, typeof wort === 'string' ? wort : null);
			return r === 'ok' ? { stichwortGesetzt: true } : fail(400, { grund: `stichwort-${r}` });
		} catch (err) {
			return ausFehler(err);
		}
	},

	autoBestaetigen: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		const an = f.form.get('an');
		if (an !== '1' && an !== '0') return fail(400, { grund: 'Ungueltige Eingabe' });
		try {
			await autoBestaetigenSetzen(f.k, an === '1');
		} catch (err) {
			return ausFehler(err);
		}
		return { autoBestaetigen: an === '1' };
	},

	loeschen: async ({ locals, request }) => {
		const f = await formularFuerAngezeigten(locals, request);
		if ('fehler' in f) return f.fehler;
		let r: 'ok' | 'nicht-leer';
		try {
			r = await haushaltLoeschenWennLeer(f.k);
		} catch (err) {
			return ausFehler(err);
		}
		if (r !== 'ok') return fail(400, { grund: 'nicht-leer' });
		redirect(303, '/');
	}
};
