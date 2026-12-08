import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	liste: vi.fn(async () => ({ bons: [], zaehler: { brauchtDich: 0 } })),
	eingang: vi.fn(async () => [{ zuordnungId: 'z1', offen: true }])
}));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/bons/liste', async (original) => ({
	...(await original<typeof import('$lib/server/bons/liste')>()),
	listeLaden: mocks.liste
}));
vi.mock('$lib/server/zuordnung/eingangsliste', () => ({ eingangLaden: mocks.eingang }));

import { load } from './+page.server';

function ereignis(rolle: string) {
	return {
		locals: { user: { id: 'u1' }, zugriff: { haushaltId: 'h1', nutzerId: 'u1', rolle } },
		url: new URL('http://localhost/inbox')
	} as never;
}

beforeEach(() => vi.clearAllMocks());

/** R2a: „Von anderen Haushalten“ oben im Posteingang (Entwurf „Eingang“). */
describe('Posteingang laden (R2a)', () => {
	it('liefert den Eingang; entscheiden darf der Verwalter', async () => {
		const d = (await load(ereignis('verwalter'))) as Record<string, unknown>;
		expect(d.eingang).toEqual([{ zuordnungId: 'z1', offen: true }]);
		expect(d.darfEntscheiden).toBe(true);
	});

	it('Mitglied sieht den Eingang, entscheidet aber nicht', async () => {
		const d = (await load(ereignis('mitglied'))) as Record<string, unknown>;
		expect(d.eingang).toHaveLength(1);
		expect(d.darfEntscheiden).toBe(false);
	});
});
