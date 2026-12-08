import { describe, it, expect, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

/** R2a: „Erneut lesen“ eines fehlgeschlagenen Bons mit abgeschickten Positionen → 409 mit dem Satz. */
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/queue/boss', () => ({ enqueueExtraction: vi.fn() }));
vi.mock('$lib/server/bons/liste', () => ({
	bonReaktivieren: vi.fn(async () => null),
	bonLaden: vi.fn(async () => ({ id: 'r1', status: 'failed' })),
	bonAlsFehlgeschlagenMarkieren: vi.fn()
}));
vi.mock('$lib/server/zuordnung/sperren', async (orig) => ({
	...(await orig<typeof import('$lib/server/zuordnung/sperren')>()),
	hatAbgeschickte: vi.fn(async () => true)
}));

import { POST } from './+server';

describe('POST /api/receipts/[id]/reprocess (R2a)', () => {
	it('fehlgeschlagen mit abgeschickten Positionen → 409 „erst zurücknehmen“', async () => {
		const e = await (POST({ params: { id: 'r1' }, locals: { user: { id: 'u1' }, zugriff: { haushaltId: 'h1', nutzerId: 'u1', rolle: 'mitglied' } } } as never) as Promise<unknown>).catch((x) => x);
		expect(isHttpError(e, 409)).toBe(true);
		expect((e as { body: { message: string } }).body.message).toBe('Dieser Bon hat Positionen an einen anderen Haushalt abgeschickt — erst zurücknehmen.');
	});
});
