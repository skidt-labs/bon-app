import { describe, it, expect, vi } from 'vitest';
import { eingangEntscheiden } from './eingang';

const antwort = (status: number, rumpf: unknown) => vi.fn(async () => new Response(JSON.stringify(rumpf), { status }));

/** R2a: Annehmen/Ablehnen eines Eingangs (Routen /api/zuordnungen/[id]/…). */
describe('eingangEntscheiden', () => {
	it('ruft die Route der Entscheidung auf', async () => {
		const f = antwort(200, { ergebnis: 'ok' });
		expect(await eingangEntscheiden('z1', 'ablehnen', f as never)).toEqual({ ok: true });
		expect(f).toHaveBeenCalledWith('/api/zuordnungen/z1/ablehnen', { method: 'POST' });
	});

	it('gibt die Meldung des Servers weiter', async () => {
		const f = antwort(409, { message: 'Schon entschieden.', ergebnis: 'schon-entschieden' });
		expect(await eingangEntscheiden('z1', 'annehmen', f as never)).toEqual({ ok: false, meldung: 'Schon entschieden.' });
	});

	it('404: der Eingang ist weg (zurückgenommen) — sagt es so', async () => {
		const f = antwort(404, { message: 'Not Found' });
		expect(await eingangEntscheiden('z1', 'annehmen', f as never)).toEqual({
			ok: false,
			meldung: 'Diesen Eingang gibt es nicht mehr — vielleicht hat der andere Haushalt ihn zurückgenommen.'
		});
	});

	it('ohne Verbindung eine verständliche Meldung', async () => {
		const f = vi.fn(async () => {
			throw new Error('offline');
		});
		expect(await eingangEntscheiden('z1', 'annehmen', f as never)).toEqual({ ok: false, meldung: 'Keine Verbindung — bitte später noch einmal versuchen.' });
	});

	it('Zurücknehmen (Absender): eigene Route, eigene 404-Meldung', async () => {
		const ok = antwort(200, { ergebnis: 'ok' });
		expect(await eingangEntscheiden('z1', 'zuruecknehmen', ok as never)).toEqual({ ok: true });
		expect(ok).toHaveBeenCalledWith('/api/zuordnungen/z1/zuruecknehmen', { method: 'POST' });
		const weg = antwort(404, { message: 'Not Found' });
		expect(await eingangEntscheiden('z1', 'zuruecknehmen', weg as never)).toEqual({
			ok: false,
			meldung: 'Diese Zuordnung gibt es nicht mehr — vielleicht hat der andere Haushalt schon abgelehnt.'
		});
	});
});
