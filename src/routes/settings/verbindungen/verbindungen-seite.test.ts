import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';

const mocks = vi.hoisted(() => ({ wirft: false, ergebnis: 'ok' as string }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/zuordnung/verbindungen', async () => {
	const { KeineBerechtigung } = await import('$lib/server/zugriff/faehigkeiten');
	const antwort = vi.fn(async () => {
		if (mocks.wirft) throw new KeineBerechtigung();
		return mocks.ergebnis;
	});
	return {
		verbindungAnfragen: antwort,
		verbindungAnnehmen: antwort,
		verbindungAblehnen: antwort,
		verbindungEinstellen: antwort,
		verbindungTrennen: antwort,
		verbindungenLaden: vi.fn(async () => {
			if (mocks.wirft) throw new KeineBerechtigung();
			return [];
		}),
		offeneEingaengeZwischen: vi.fn(async () => 0)
	};
});

import { actions, load } from './+page.server';
import { verbindungAnfragen, verbindungTrennen } from '$lib/server/zuordnung/verbindungen';

const k = { haushaltId: 'h1', nutzerId: 'u1', rolle: 'mitglied' as const };
function ereignis(form: Record<string, string>) {
	const f = new FormData();
	for (const [key, v] of Object.entries({ haushalt: 'h1', ...form })) f.set(key, v);
	return {
		locals: { user: { id: 'u1' }, zugriff: k },
		request: new Request('http://x/settings/verbindungen', { method: 'POST', body: f })
	} as never;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.wirft = false;
	mocks.ergebnis = 'ok';
});

describe('/settings/verbindungen', () => {
	it('Aktionen ohne `verbinden` → 403', async () => {
		mocks.wirft = true;
		for (const [name, form] of [
			['anfragen', { stichwort: 'zuhause', eingang: 'direkt' }],
			['annehmen', { verbindungId: 'v1', eingang: 'direkt' }],
			['ablehnen', { verbindungId: 'v1' }],
			['einstellen', { verbindungId: 'v1', eingang: 'fragen' }],
			['trennen', { verbindungId: 'v1' }]
		] as const) {
			expect(await actions[name](ereignis(form)), name).toMatchObject({ status: 403 });
		}
	});

	it('Seite ohne `verbinden` → 403', async () => {
		mocks.wirft = true;
		await expect(load({ locals: { user: { id: 'u1' }, zugriff: k } } as never)).rejects.toMatchObject({ status: 403 });
	});

	it('Anfragen reicht Stichwort, Eingang und Preise weiter; Meldung statt Fehler bei unbekannt', async () => {
		const b = { ...k, rolle: 'besitzer' as const };
		const mit = (form: Record<string, string>) => {
			const e = ereignis(form) as unknown as { locals: { zugriff: unknown } };
			e.locals.zugriff = b;
			return e as never;
		};
		expect(await actions.anfragen(mit({ stichwort: 'zuhause', eingang: 'fragen', preise: 'ja' }))).toEqual({ angefragt: true });
		expect(verbindungAnfragen).toHaveBeenCalledWith(b, 'zuhause', 'fragen', true);
		mocks.ergebnis = 'unbekannt';
		expect(await actions.anfragen(mit({ stichwort: 'gibtsnicht', eingang: 'direkt' }))).toMatchObject({ status: 400, data: { grund: 'unbekannt' } });
		expect(await actions.anfragen(mit({ stichwort: 'x', eingang: 'quatsch' }))).toMatchObject({ status: 400 });
	});

	it('Formular eines anderen Haushalts (Wechsel im anderen Tab) → 409, nichts getan', async () => {
		expect(await actions.trennen(ereignis({ haushalt: 'h2', verbindungId: 'v1' }))).toMatchObject({ status: 409, data: { grund: 'gewechselt' } });
		expect(verbindungTrennen).not.toHaveBeenCalled();
	});
});
