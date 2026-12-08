import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

/**
 * R2a: PUT und confirm reichen das Abschick-Ergebnis durch und machen aus einer abgewiesenen
 * Vormerkung den passenden Status. Die Logik selbst pruefen senden.db.test.ts und korrekturen.
 */
const mocks = vi.hoisted(() => ({ wirft: null as unknown, ergebnis: null as unknown, status: 'review' }));
vi.mock('$lib/server/db', () => ({ db: { transaction: async (f: (tx: unknown) => unknown) => f({}) } }));
vi.mock('$lib/server/bons/liste', () => ({
	bonLaden: vi.fn(async () => ({ id: 'r1', status: mocks.status, vermutetesOriginalId: null }))
}));
vi.mock('$lib/server/receipts/korrekturen', async (orig) => {
	const echt = await orig<typeof import('$lib/server/receipts/korrekturen')>();
	return {
		...echt,
		originalBeimEintragen: vi.fn(async () => null),
		lernenNachtragen: vi.fn(async () => {}),
		korrekturenAnwenden: vi.fn(async (_tx: unknown, _id: string, _k: unknown, opts: { beimAbschicken?: (e: unknown) => void }) => {
			if (mocks.wirft) throw mocks.wirft;
			if (mocks.ergebnis) opts.beimAbschicken?.(mocks.ergebnis);
			return [];
		})
	};
});

import { PUT } from './+server';
import { POST as bestaetigen } from './confirm/+server';
import { ZuordnungAbgewiesen } from '$lib/server/zuordnung/senden';
import { KorrekturVerfehlt, korrekturenAnwenden } from '$lib/server/receipts/korrekturen';

const rumpf = {
	receipt: { merchantNameRaw: 'Musterladen', purchasedAt: null, totalGrossCents: 100, paymentMethod: null },
	items: [{ id: null, lineNo: 1, rawText: 'Milch', lineType: 'article', quantity: null, unit: null, unitPriceCents: null, totalPriceCents: 100, vatClass: null, appliesToLine: null, categoryId: null, fuer: null }],
	geloescht: []
};
function ereignis() {
	return {
		params: { id: 'r1' },
		request: new Request('http://x', { method: 'POST', body: JSON.stringify(rumpf) }),
		locals: { user: { id: 'u1' }, zugriff: { haushaltId: 'h1', nutzerId: 'u1', rolle: 'mitglied' } }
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
	mocks.wirft = null;
	mocks.ergebnis = null;
	mocks.status = 'review';
});

describe('R2a: Zuordnung in PUT und confirm', () => {
	it('abgewiesene Vormerkung → 400 bzw. 403 mit der Meldung', async () => {
		for (const handler of [PUT, bestaetigen]) {
			mocks.wirft = new ZuordnungAbgewiesen(400, 'Mit diesem Haushalt ist dein Haushalt nicht verbunden.');
			const e = await fang(handler(ereignis()));
			expect(isHttpError(e, 400)).toBe(true);
			expect((e as { body: { message: string } }).body.message).toBe('Mit diesem Haushalt ist dein Haushalt nicht verbunden.');
			mocks.wirft = new ZuordnungAbgewiesen(403, 'nein');
			expect(isHttpError(await fang(handler(ereignis())), 403)).toBe(true);
		}
	});

	it('das Abschick-Ergebnis steht in der Antwort', async () => {
		mocks.ergebnis = { abgeschickt: [{ haushalt: 'Haushalt Beispiel', positionen: 2 }], weggefallen: [] };
		for (const handler of [PUT, bestaetigen]) {
			const antwort = (await handler(ereignis())) as Response;
			expect(await antwort.json()).toEqual({ ok: true, zuordnung: mocks.ergebnis });
		}
		mocks.ergebnis = null;
		expect(await ((await PUT(ereignis())) as Response).json()).toEqual({ ok: true });
	});
});

describe('R2a: Ziel-Bon in PUT und confirm', () => {
	it('gesperrte Änderung am Ziel-Bon (KorrekturVerfehlt ziel) → 409 mit der Meldung und code ziel', async () => {
		mocks.status = 'confirmed';
		mocks.wirft = new KorrekturVerfehlt('Ziel-Bon gesperrt: zeile', 'ziel');
		const e = await fang(PUT(ereignis()));
		expect(isHttpError(e, 409)).toBe(true);
		expect((e as { body: unknown }).body).toEqual({
			message: 'Dieser Bon kam von einem anderen Haushalt: nur die Kategorien lassen sich ändern.',
			code: 'ziel'
		});
	});

	it('confirm-Route am Ziel-Bon (im Eingang oder schon angenommen) → 409, nichts geschrieben', async () => {
		vi.mocked(korrekturenAnwenden).mockClear();
		for (const status of ['eingang', 'confirmed']) {
			mocks.status = status;
			const e = await fang(bestaetigen(ereignis()));
			expect(isHttpError(e, 409)).toBe(true);
		}
		expect(korrekturenAnwenden).not.toHaveBeenCalled();
	});

	it('PUT an einem Ziel-Bon im Eingang → 409 (nur Annehmen/Ablehnen)', async () => {
		mocks.status = 'eingang';
		expect(isHttpError(await fang(PUT(ereignis())), 409)).toBe(true);
	});
});

describe('R2a: abgeschickte Zeilen in PUT und confirm', () => {
	it('KorrekturVerfehlt(abgeschickt) → 409 mit code abgeschickt und dem Satz zum Zuruecknehmen', async () => {
		for (const handler of [PUT, bestaetigen]) {
			mocks.wirft = new KorrekturVerfehlt('abgeschickte Zeile: Zeile 2', 'abgeschickt');
			const e = await fang(handler(ereignis()));
			expect(isHttpError(e, 409)).toBe(true);
			expect((e as { body: unknown }).body).toEqual({
				message: 'Dieser Bon hat Positionen an einen anderen Haushalt abgeschickt — erst zurücknehmen.',
				code: 'abgeschickt'
			});
		}
	});
});
