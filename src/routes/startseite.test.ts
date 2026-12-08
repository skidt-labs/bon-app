import { describe, it, expect, vi } from 'vitest';
import { isRedirect } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({ laden: vi.fn(async () => ({ start: true })) }));
vi.mock('$lib/server/db', () => ({ db: {} }));
vi.mock('$lib/server/dashboard/laden', () => ({ startseiteLaden: mocks.laden }));

import { load } from './+page.server';

function ereignis(rolle: string) {
	return { locals: { user: { id: 'u1' }, zugriff: { haushaltId: 'h1', nutzerId: 'u1', rolle } } } as never;
}

describe('Startseite', () => {
	it('schickt den Bon-Scanner auf /scan', async () => {
		let e: unknown;
		try {
			await load(ereignis('bon_scanner'));
		} catch (x) {
			e = x;
		}
		expect(isRedirect(e) && e.location === '/scan').toBe(true);
		expect(mocks.laden).not.toHaveBeenCalled();
	});

	it('laedt fuer alle anderen die Startseite', async () => {
		expect(await load(ereignis('mitglied'))).toEqual({ start: true });
	});
});
