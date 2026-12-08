import { describe, it, expect, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({ bonLaden: vi.fn(), readFile: vi.fn(async () => Buffer.from('%PDF-1.4')) }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/bons/liste', () => ({ bonLaden: mocks.bonLaden }));
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }));

import { GET } from './+server';

const ev = (user: unknown = { id: 'u1' }) =>
	({ params: { id: 'r1' }, locals: { user, zugriff: { haushaltId: 'h', nutzerId: 'u1', rolle: 'mitglied' } } }) as unknown as Parameters<typeof GET>[0];
const fang = (p: () => unknown) => Promise.resolve().then(p).catch((e) => e);

describe('GET /receipts/[id]/pdf', () => {
	it('401 ohne Anmeldung', async () => expect(isHttpError(await fang(() => GET(ev(null))), 401)).toBe(true));
	it('404, wenn nicht sichtbar', async () => {
		mocks.bonLaden.mockResolvedValue(null);
		expect(isHttpError(await fang(() => GET(ev())), 404)).toBe(true);
	});
	it('404 bei einem Foto-Bon', async () => {
		mocks.bonLaden.mockResolvedValue({ id: 'r1', pdfPath: null });
		expect(isHttpError(await fang(() => GET(ev())), 404)).toBe(true);
	});
	it('liefert das PDF als Anhang, ohne Sniffing', async () => {
		mocks.bonLaden.mockResolvedValue({ id: 'r1', pdfPath: '2026/11/a.pdf', purchasedAt: new Date('2026-11-06T10:00:00Z'), createdAt: new Date() });
		const res = await GET(ev());
		expect(res.headers.get('content-type')).toBe('application/pdf');
		expect(res.headers.get('content-disposition')).toBe('attachment; filename="bon-2026-11-06.pdf"');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(res.headers.get('cache-control')).toBe('private, max-age=0');
	});
});
