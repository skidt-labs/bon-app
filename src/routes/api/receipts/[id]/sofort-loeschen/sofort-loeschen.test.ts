import { describe, it, expect, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({ sofortLoeschen: vi.fn() }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/bons/sofortLoeschen', () => ({ sofortLoeschen: mocks.sofortLoeschen }));

import { POST } from './+server';

const ev = (user: unknown = { id: 'u1' }) =>
	({ params: { id: 'r1' }, locals: { user, zugriff: { haushaltId: 'h', nutzerId: 'u1', rolle: 'mitglied' } } }) as unknown as Parameters<typeof POST>[0];

describe('POST /api/receipts/[id]/sofort-loeschen', () => {
	it('401 ohne Anmeldung', async () => {
		const e = await Promise.resolve().then(() => POST(ev(null))).catch((x) => x);
		expect(isHttpError(e, 401)).toBe(true);
	});
	it('ok', async () => {
		mocks.sofortLoeschen.mockResolvedValue({ ok: true });
		const res = await POST(ev());
		expect(await res.json()).toEqual({ ok: true });
	});
	it('Ablehnung mit Status und Satz', async () => {
		mocks.sofortLoeschen.mockResolvedValue({ ok: false, status: 409, meldung: 'zu alt' });
		const e = await Promise.resolve().then(() => POST(ev())).catch((x) => x);
		expect(isHttpError(e, 409)).toBe(true);
		expect(e.body.message).toBe('zu alt');
	});
});
