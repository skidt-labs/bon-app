import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	zaehler: vi.fn(async () => ({ brauchtDich: 5, posteingang: 7 })),
	mitgliedschaften: vi.fn(async () => [
		{ householdId: 'h1', name: 'Haushalt Eins', rolle: 'besitzer', standard: true },
		{ householdId: 'h2', name: 'Haushalt Zwei', rolle: 'bon_scanner', standard: false }
	])
}));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/bons/liste', () => ({ zaehlerLaden: mocks.zaehler }));
vi.mock('$lib/server/haushalt/mitglieder', () => ({ mitgliedschaftenLaden: mocks.mitgliedschaften }));

import { load } from './+layout.server';

function ereignis(haushaltId: string, rolle: string) {
	return {
		locals: { user: { id: 'u1', householdId: haushaltId, rolle }, zugriff: { haushaltId, nutzerId: 'u1', rolle } }
	} as never;
}

beforeEach(() => vi.clearAllMocks());

describe('Layout-Daten (0.16.0)', () => {
	it('liefert alle Mitgliedschaften und den aktiven Haushalt', async () => {
		const d = (await load(ereignis('h1', 'besitzer'))) as Record<string, unknown>;
		expect(d.haushalte).toEqual([
			{ id: 'h1', name: 'Haushalt Eins' },
			{ id: 'h2', name: 'Haushalt Zwei' }
		]);
		expect(d.haushaltId).toBe('h1');
		expect(d.haushalt).toBe('Haushalt Eins');
		expect(d.rolle).toBe('besitzer');
		expect(d.darf).toEqual({ pruefen: true, auswerten: true, verbinden: true });
		// R2a: die Zahl am Posteingang zaehlt auch neue Eingaenge anderer Haushalte (zaehlerAus).
		expect(d.zaehler).toEqual({ posteingang: 7 });
	});

	it('Bon-Scanner: nichts pruefen, nichts auswerten, kein Zaehler', async () => {
		const d = (await load(ereignis('h2', 'bon_scanner'))) as Record<string, unknown>;
		expect(d.haushalt).toBe('Haushalt Zwei');
		expect(d.darf).toEqual({ pruefen: false, auswerten: false, verbinden: false });
		expect(d.zaehler).toEqual({ posteingang: 0 });
		expect(mocks.zaehler).not.toHaveBeenCalled();
	});

	it('ohne Anmeldung leer', async () => {
		const d = (await load({ locals: { user: null, zugriff: null } } as never)) as Record<string, unknown>;
		expect(d).toMatchObject({ user: null, haushalt: null, haushalte: [], zaehler: { posteingang: 0 } });
	});
});
