import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ protokoll: [] as { aktion: string; ziel: string; details: unknown }[] }));

vi.mock('$env/dynamic/private', () => ({ env: { SUPERUSER_OIDC_SUB: 'sub-betreiber' } }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/betrieb/protokoll', () => ({
	protokolliere: vi.fn(async (_db: unknown, e: { aktion: string; ziel: string; details: unknown }) => {
		mocks.protokoll.push({ aktion: e.aktion, ziel: e.ziel, details: e.details });
	})
}));
vi.mock('$lib/server/betrieb/verwaltung', () => ({
	HaushaltNichtLeer: class extends Error {},
	SelbstSperrung: class extends Error {},
	haushalteUebersicht: vi.fn(),
	nutzerUebersicht: vi.fn(),
	haushaltAnlegen: vi.fn(),
	betriebStichwortSetzen: vi.fn(),
	betriebEinladungErzeugen: vi.fn(),
	haushaltLoeschen: vi.fn(),
	nutzerSperren: vi.fn(),
	nutzerEntsperren: vi.fn(),
	selbstbedienungLesen: vi.fn(),
	selbstbedienungSetzen: vi.fn(),
	offeneEinladungen: vi.fn(),
	haushaltsName: vi.fn(async () => 'Familie Beispiel'),
	nutzerName: vi.fn(async () => 'Erika')
}));

import { actions } from './+page.server';
import { haushaltAnlegen, betriebStichwortSetzen, betriebEinladungErzeugen } from '$lib/server/betrieb/verwaltung';

const betreiber = { user: { id: 'u1', oidcSub: 'sub-betreiber' } };
function ereignis(form: Record<string, string>) {
	const f = new FormData();
	for (const [k, v] of Object.entries(form)) f.set(k, v);
	return {
		locals: betreiber,
		url: new URL('http://x/betrieb'),
		request: new Request('http://x/betrieb', { method: 'POST', body: f })
	} as never;
}

beforeEach(() => {
	mocks.protokoll = [];
	vi.mocked(haushaltAnlegen).mockReset();
	vi.mocked(betriebStichwortSetzen).mockReset();
	vi.mocked(betriebEinladungErzeugen).mockReset();
});

const ab = new Date('2026-12-14T10:00:00Z');

describe('/betrieb: Haushalt anlegen mit Stichwort und Einladungen je Rolle', () => {
	it('legt je Rolle so viele Einladungen an wie gewuenscht und zeigt die Links mit Rolle', async () => {
		vi.mocked(haushaltAnlegen).mockResolvedValue({
			householdId: 'h1',
			einladungen: [
				{ rolle: 'besitzer', token: 't1', laeuftAbAm: ab },
				{ rolle: 'besitzer', token: 't2', laeuftAbAm: ab },
				{ rolle: 'verwalter', token: 't3', laeuftAbAm: ab }
			]
		});
		const r = await actions.haushaltAnlegen(
			ereignis({ name: ' Haushalt Musterhaus ', stichwort: 'musterhaus', anzahl_besitzer: '2', anzahl_verwalter: '1', anzahl_mitglied: '0' })
		);
		expect(haushaltAnlegen).toHaveBeenCalledWith('Haushalt Musterhaus', 'musterhaus', ['besitzer', 'besitzer', 'verwalter'], 'u1');
		expect(r).toMatchObject({
			name: 'Haushalt Musterhaus',
			links: [
				{ rolle: 'besitzer', link: 'http://x/einladung/t1' },
				{ rolle: 'besitzer', link: 'http://x/einladung/t2' },
				{ rolle: 'verwalter', link: 'http://x/einladung/t3' }
			]
		});
		expect(mocks.protokoll[0]).toMatchObject({ aktion: 'haushalt.angelegt', ziel: 'Haushalt Musterhaus' });
	});

	it('Anzahl ausserhalb 0–4 oder ohne Namen → 400, nichts angelegt', async () => {
		expect(await actions.haushaltAnlegen(ereignis({ name: 'X', anzahl_besitzer: '5' }))).toMatchObject({ status: 400 });
		expect(await actions.haushaltAnlegen(ereignis({ name: '', anzahl_besitzer: '1' }))).toMatchObject({ status: 400 });
		expect(haushaltAnlegen).not.toHaveBeenCalled();
	});

	it('ungueltiges oder vergebenes Stichwort → 400 mit Grund', async () => {
		vi.mocked(haushaltAnlegen).mockResolvedValue('vergeben');
		const r = await actions.haushaltAnlegen(ereignis({ name: 'X', stichwort: 'zuhause', anzahl_besitzer: '1' }));
		expect(r).toMatchObject({ status: 400, data: { grund: expect.stringContaining('schon') } });
		expect(mocks.protokoll).toEqual([]);
	});

	it('Stichwort aendern protokolliert und meldet Fehler', async () => {
		vi.mocked(betriebStichwortSetzen).mockResolvedValueOnce('ok').mockResolvedValueOnce('ungueltig');
		await actions.stichwort(ereignis({ householdId: 'h1', stichwort: 'zuhause' }));
		expect(mocks.protokoll).toEqual([
			{ aktion: 'haushalt.stichwort', ziel: 'Familie Beispiel', details: { householdId: 'h1', stichwort: 'zuhause' } }
		]);
		expect(await actions.stichwort(ereignis({ householdId: 'h1', stichwort: 'privat' }))).toMatchObject({ status: 400 });
	});

	it('Einladung fuer bestehenden Haushalt: nur bekannte Rollen', async () => {
		vi.mocked(betriebEinladungErzeugen).mockResolvedValue({ rolle: 'besitzer', token: 't9', laeuftAbAm: ab });
		const r = await actions.einladung(ereignis({ householdId: 'h1', rolle: 'besitzer' }));
		expect(betriebEinladungErzeugen).toHaveBeenCalledWith('h1', 'besitzer', 'u1');
		expect(r).toMatchObject({ name: 'Familie Beispiel', links: [{ rolle: 'besitzer', link: 'http://x/einladung/t9' }] });
		expect(mocks.protokoll[0]).toMatchObject({ aktion: 'haushalt.einladung', ziel: 'Familie Beispiel' });
		expect(await actions.einladung(ereignis({ householdId: 'h1', rolle: 'betreiber' }))).toMatchObject({ status: 400 });
	});
});

describe('/betrieb: Protokoll nennt das Ziel beim Namen', () => {
	it('beim Loeschen eines Haushalts: Name im ziel, ID in den details', async () => {
		await actions.haushaltLoeschen(ereignis({ householdId: 'h-uuid' }));
		expect(mocks.protokoll).toEqual([{ aktion: 'haushalt.geloescht', ziel: 'Familie Beispiel', details: { householdId: 'h-uuid' } }]);
	});

	it('beim Sperren und Entsperren: displayName im ziel, ID in den details', async () => {
		await actions.sperren(ereignis({ userId: 'n-uuid', an: 'ja' }));
		await actions.sperren(ereignis({ userId: 'n-uuid', an: 'nein' }));
		expect(mocks.protokoll).toEqual([
			{ aktion: 'nutzer.gesperrt', ziel: 'Erika', details: { userId: 'n-uuid' } },
			{ aktion: 'nutzer.entsperrt', ziel: 'Erika', details: { userId: 'n-uuid' } }
		]);
	});
});
