import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

/**
 * R2a: die drei Wege am Eingang (annehmen, ablehnen, zuruecknehmen). Die Regeln selbst pruefen
 * zuordnung/eingang.db.test.ts gegen die Datenbank; hier geht es um Antwort und Status.
 */
const mocks = vi.hoisted(() => ({ ergebnis: 'ok' as string, wirft: false }));
vi.mock('$lib/server/zuordnung/eingang', async () => {
	const { KeineBerechtigung } = await import('$lib/server/zugriff/faehigkeiten');
	const f = vi.fn(async () => {
		if (mocks.wirft) throw new KeineBerechtigung();
		return mocks.ergebnis;
	});
	return { eingangAnnehmen: f, eingangAblehnen: f, zuordnungZuruecknehmen: f };
});

import { POST as annehmen } from './[id]/annehmen/+server';
import { POST as ablehnen } from './[id]/ablehnen/+server';
import { POST as zuruecknehmen } from './[id]/zuruecknehmen/+server';

const WEGE = [annehmen, ablehnen, zuruecknehmen];

function ereignis(angemeldet = true) {
	return {
		params: { id: 'z1' },
		locals: angemeldet ? { user: { id: 'u1' }, zugriff: { haushaltId: 'h1', nutzerId: 'u1', rolle: 'mitglied' } } : {}
	} as never;
}
async function fang(p: unknown) {
	try {
		return await p;
	} catch (e) {
		return e;
	}
}

beforeEach(() => {
	mocks.ergebnis = 'ok';
	mocks.wirft = false;
});

describe('R2a: /api/zuordnungen/[id]/…', () => {
	it('ok → 200 mit { ergebnis }', async () => {
		for (const weg of WEGE) {
			const res = (await weg(ereignis())) as Response;
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ ergebnis: 'ok' });
		}
	});

	it('ohne Fähigkeit (Mitglied annehmen, Scanner zurücknehmen) → 403', async () => {
		mocks.wirft = true;
		for (const weg of WEGE) expect(isHttpError(await fang(weg(ereignis())), 403)).toBe(true);
	});

	it('unbekannt → 404', async () => {
		mocks.ergebnis = 'unbekannt';
		for (const weg of WEGE) expect(isHttpError(await fang(weg(ereignis())), 404)).toBe(true);
	});

	it('schon entschieden, eigenständig, angefasst → 409 mit { ergebnis } und Meldung', async () => {
		for (const [weg, ergebnis] of [
			[annehmen, 'schon-entschieden'],
			[ablehnen, 'eigenstaendig'],
			[zuruecknehmen, 'angefasst'],
			[zuruecknehmen, 'eigenstaendig']
		] as const) {
			mocks.ergebnis = ergebnis;
			const e = await fang(weg(ereignis()));
			expect(isHttpError(e, 409)).toBe(true);
			expect((e as { body: { ergebnis: string; message: string } }).body).toMatchObject({ ergebnis });
			expect((e as { body: { message: string } }).body.message.length).toBeGreaterThan(10);
		}
	});

	it('nicht angemeldet → 401', async () => {
		for (const weg of WEGE) expect(isHttpError(await fang(weg(ereignis(false))), 401)).toBe(true);
	});
});
