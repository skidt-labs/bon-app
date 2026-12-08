import { describe, it, expect, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({ rolle: 'bon_scanner' as string }));
vi.mock('$lib/server/auth/session', () => ({
	SESSION_COOKIE: 'bon_session',
	validateSession: async () => ({ id: 'u1', householdId: 'h1', rolle: mocks.rolle })
}));

import { handle } from './hooks.server';

function aufruf(routeId: string | null, methode = 'GET') {
	const event = {
		cookies: { get: () => 's1' },
		locals: {} as Record<string, unknown>,
		route: { id: routeId },
		request: new Request('http://bon.local/x', { method: methode }),
		url: new URL(`http://bon.local${routeId ?? '/gibt-es-nicht'}`)
	};
	const resolve = vi.fn(async () => new Response('ok'));
	return { lauf: handle({ event, resolve } as never), resolve };
}

async function fang(p: unknown) {
	try {
		return await p;
	} catch (e) {
		return e;
	}
}

describe('hooks: Bon-Scanner-Waechter', () => {
	it('laesst den Scanner auf /scan', async () => {
		mocks.rolle = 'bon_scanner';
		const { lauf, resolve } = aufruf('/scan');
		await lauf;
		expect(resolve).toHaveBeenCalled();
	});

	it('Seite ausserhalb der Liste → 403', async () => {
		mocks.rolle = 'bon_scanner';
		const { lauf, resolve } = aufruf('/dashboard');
		expect(isHttpError(await fang(lauf), 403)).toBe(true);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('R2a: /settings/verbindungen ist fuer den Scanner zu (GET und POST)', async () => {
		mocks.rolle = 'bon_scanner';
		for (const methode of ['GET', 'POST']) {
			const { lauf, resolve } = aufruf('/settings/verbindungen', methode);
			expect(isHttpError(await fang(lauf), 403)).toBe(true);
			expect(resolve).not.toHaveBeenCalled();
		}
	});

	it('R2a: die Eingangs-Wege sind fuer den Scanner zu', async () => {
		mocks.rolle = 'bon_scanner';
		for (const weg of ['annehmen', 'ablehnen', 'zuruecknehmen']) {
			const { lauf, resolve } = aufruf(`/api/zuordnungen/z1/${weg}`, 'POST');
			expect(((await lauf) as Response).status).toBe(403);
			expect(resolve).not.toHaveBeenCalled();
		}
	});

	it('API ausserhalb der Liste → 403 als JSON mit message', async () => {
		mocks.rolle = 'bon_scanner';
		const { lauf, resolve } = aufruf('/api/receipts/[id]/confirm', 'POST');
		const res = (await lauf) as Response;
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ message: 'Als Bon-Scanner kannst du nur Bons hochladen.' });
		expect(resolve).not.toHaveBeenCalled();
	});

	it('andere Rollen betrifft es nicht', async () => {
		mocks.rolle = 'mitglied';
		const { lauf, resolve } = aufruf('/dashboard');
		await lauf;
		expect(resolve).toHaveBeenCalled();
	});
});
