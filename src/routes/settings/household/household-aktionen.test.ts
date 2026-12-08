import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Abschlusspruefung I2: die aktive Haushalt-Wahl haengt an der SITZUNG (je Browser), die
 * Seite zeigt den Haushalt von ihrem Ladezeitpunkt. Wer in einem anderen Tab gewechselt hat,
 * darf mit dem alten Formular nicht im NEUEN Haushalt einladen, austreten usw. — jedes
 * Formular traegt den Haushalt, fuer den es gebaut wurde, und die Aktion prueft ihn.
 */
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/household', () => ({ mitgliederMitZaehlung: vi.fn() }));
vi.mock('$lib/server/haushalt/mitglieder', () => ({ mitgliederEinesHaushalts: vi.fn(), mitgliedschaftenLaden: vi.fn() }));
vi.mock('$lib/server/haushalt/einladungen', () => ({
	einladungErzeugen: vi.fn(async () => ({ token: 't', laeuftAbAm: new Date() })),
	rolleSetzen: vi.fn(),
	mitgliedEntfernen: vi.fn(),
	Schutzregel: class extends Error {},
	MitgliedNichtGefunden: class extends Error {},
	entfernenVorschau: vi.fn(),
	haushaltIstLeer: vi.fn()
}));
vi.mock('$lib/server/haushalt/haushalt', () => ({
	austreten: vi.fn(async () => 'ok'),
	haushaltUmbenennen: vi.fn(async () => 'ok'),
	stichwortSetzen: vi.fn(async () => 'ok'),
	autoBestaetigenSetzen: vi.fn(async () => undefined),
	haushaltLoeschenWennLeer: vi.fn(async () => 'ok')
}));

import { actions } from './+page.server';
import { einladungErzeugen, rolleSetzen, mitgliedEntfernen } from '$lib/server/haushalt/einladungen';
import { austreten, haushaltUmbenennen, stichwortSetzen, autoBestaetigenSetzen, haushaltLoeschenWennLeer } from '$lib/server/haushalt/haushalt';
import { KeineBerechtigung } from '$lib/server/zugriff/faehigkeiten';

const AKTIV = 'haushalt-wolfenkamp';
function ereignis(form: Record<string, string>) {
	const f = new FormData();
	for (const [k, v] of Object.entries(form)) f.set(k, v);
	return {
		locals: { user: { id: 'u1' }, zugriff: { haushaltId: AKTIV, nutzerId: 'u1', rolle: 'besitzer' } },
		url: new URL('http://x/settings/household'),
		request: new Request('http://x/settings/household', { method: 'POST', body: f })
	} as never;
}

const FAELLE = [
	['einladen', { rolle: 'mitglied' }, einladungErzeugen],
	['rolle', { zielUserId: 'u2', rolle: 'mitglied' }, rolleSetzen],
	['entfernen', { zielUserId: 'u2' }, mitgliedEntfernen],
	['austreten', {}, austreten],
	['umbenennen', { name: 'Neu' }, haushaltUmbenennen],
	['stichwort', { stichwort: 'neu' }, stichwortSetzen],
	['autoBestaetigen', { an: '1' }, autoBestaetigenSetzen],
	['loeschen', {}, haushaltLoeschenWennLeer]
] as const;

beforeEach(() => vi.clearAllMocks());

describe('Haushaltsseite: Aktionen nur fuer den Haushalt, den die Seite zeigt', () => {
	it.each(FAELLE)('%s mit einem anderen Haushalt im Formular → 409, nichts passiert', async (name, felder, fn) => {
		const r = await (actions as Record<string, (e: never) => Promise<unknown>>)[name](
			ereignis({ ...felder, haushalt: 'haushalt-zentrale' })
		);
		expect(r).toMatchObject({ status: 409, data: { grund: 'gewechselt' } });
		expect(fn).not.toHaveBeenCalled();
	});

	it.each(FAELLE)('%s ohne Haushalt im Formular → 409 (alte Seite)', async (name, felder, fn) => {
		const r = await (actions as Record<string, (e: never) => Promise<unknown>>)[name](ereignis({ ...felder }));
		expect(r).toMatchObject({ status: 409 });
		expect(fn).not.toHaveBeenCalled();
	});

	it.each(FAELLE)('%s mit dem aktiven Haushalt im Formular laeuft', async (name, felder, fn) => {
		// austreten/loeschen leiten weiter (redirect wirft) — hier zaehlt nur, dass es lief.
		await (actions as Record<string, (e: never) => Promise<unknown>>)[name](ereignis({ ...felder, haushalt: AKTIV })).catch(() => undefined);
		expect(fn).toHaveBeenCalled();
	});
});

describe('Aktion autoBestaetigen (Regel B)', () => {
	const aufruf = (form: Record<string, string>) =>
		(actions as Record<string, (e: never) => Promise<unknown>>).autoBestaetigen(ereignis({ ...form, haushalt: AKTIV }));

	it("übergibt an='1' als true und an='0' als false", async () => {
		expect(await aufruf({ an: '1' })).toEqual({ autoBestaetigen: true });
		expect(autoBestaetigenSetzen).toHaveBeenLastCalledWith(expect.objectContaining({ haushaltId: AKTIV }), true);
		await aufruf({ an: '0' });
		expect(autoBestaetigenSetzen).toHaveBeenLastCalledWith(expect.anything(), false);
	});

	it('ohne gültiges Feld an → 400', async () => {
		expect(await aufruf({ an: 'ja' })).toMatchObject({ status: 400 });
		expect(autoBestaetigenSetzen).not.toHaveBeenCalled();
	});

	it('fehlt die Berechtigung → 403', async () => {
		vi.mocked(autoBestaetigenSetzen).mockRejectedValueOnce(new KeineBerechtigung());
		expect(await aufruf({ an: '1' })).toMatchObject({ status: 403 });
	});
});
