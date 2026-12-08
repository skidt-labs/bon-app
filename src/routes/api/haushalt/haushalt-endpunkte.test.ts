import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isHttpError, isRedirect } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({ ergebnis: 'ok' as string, wechseln: vi.fn(), standard: vi.fn() }));
vi.mock('$lib/server/auth/session', () => ({ SESSION_COOKIE: 'bon_session' }));
vi.mock('$lib/server/haushalt/mitglieder', () => ({
	haushaltWechseln: async (...a: unknown[]) => (mocks.wechseln(...a), mocks.ergebnis),
	standardSetzen: async (...a: unknown[]) => (mocks.standard(...a), mocks.ergebnis)
}));

import { POST as wechseln } from './wechseln/+server';
import { POST as standard } from './standard/+server';

function ereignis(felder: Record<string, string>, angemeldet = true) {
	const body = new FormData();
	for (const [k, v] of Object.entries(felder)) body.set(k, v);
	return {
		request: new Request('http://bon.local/x', { method: 'POST', body }),
		cookies: { get: (n: string) => (n === 'bon_session' ? 's1' : undefined) },
		locals: { user: angemeldet ? { id: 'u1' } : null }
	} as never;
}

async function fang(p: unknown) {
	try {
		await p;
	} catch (e) {
		return e;
	}
	return null;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.ergebnis = 'ok';
});

describe('POST /api/haushalt/wechseln', () => {
	it('verlangt eine Anmeldung', async () => {
		expect(isHttpError(await fang(wechseln(ereignis({ haushalt: 'h2' }, false))), 401)).toBe(true);
		expect(mocks.wechseln).not.toHaveBeenCalled();
	});
	it('stellt die Sitzung um und leitet auf / um', async () => {
		const e = await fang(wechseln(ereignis({ haushalt: 'h2' })));
		expect(isRedirect(e) && e.status === 303 && e.location === '/').toBe(true);
		expect(mocks.wechseln).toHaveBeenCalledWith('s1', 'u1', 'h2');
	});
	it('kein Mitglied → 403', async () => {
		mocks.ergebnis = 'kein-mitglied';
		expect(isHttpError(await fang(wechseln(ereignis({ haushalt: 'h9' }))), 403)).toBe(true);
	});
	it('ohne Feld haushalt → 400', async () => {
		expect(isHttpError(await fang(wechseln(ereignis({}))), 400)).toBe(true);
	});
});

describe('POST /api/haushalt/standard', () => {
	it('setzt den Standard und leitet auf die Haushaltsseite um', async () => {
		const e = await fang(standard(ereignis({ haushalt: 'h2' })));
		expect(isRedirect(e) && e.status === 303 && e.location === '/settings/household').toBe(true);
		expect(mocks.standard).toHaveBeenCalledWith('u1', 'h2');
	});
	it('kein Mitglied → 403', async () => {
		mocks.ergebnis = 'kein-mitglied';
		expect(isHttpError(await fang(standard(ereignis({ haushalt: 'h9' }))), 403)).toBe(true);
	});
});
