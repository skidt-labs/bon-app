import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zwischengespeichertesFetch } from './zwischenspeicher';

let ordner: string;
beforeEach(async () => {
	ordner = await mkdtemp(join(tmpdir(), 'erkennung-speicher-'));
});
afterEach(async () => {
	await rm(ordner, { recursive: true, force: true });
});

const anfrage = (body: string) => ({ method: 'POST', body, headers: { 'content-type': 'application/json' } });

describe('zwischengespeichertesFetch', () => {
	it('zweiter Aufruf mit gleichem Body ruft echt nicht', async () => {
		const echt = vi.fn(async () => new Response('{"antwort":1}', { status: 200 }));
		const f = zwischengespeichertesFetch(ordner, echt as unknown as typeof fetch);
		const a = await f('http://modell.example.org/v1/chat/completions', anfrage('{"model":"m","text":"A"}'));
		const b = await f('http://modell.example.org/v1/chat/completions', anfrage('{"model":"m","text":"A"}'));
		expect(echt).toHaveBeenCalledTimes(1);
		expect(await a.text()).toBe('{"antwort":1}');
		expect(b.status).toBe(200);
		expect(await b.json()).toEqual({ antwort: 1 });
		const dateien = await readdir(ordner);
		expect(dateien).toHaveLength(1);
		expect((await stat(join(ordner, dateien[0]))).mode & 0o777).toBe(0o600);
	});

	it('anderer Body ruft', async () => {
		const echt = vi.fn(async () => new Response('{}', { status: 200 }));
		const f = zwischengespeichertesFetch(ordner, echt as unknown as typeof fetch);
		await f('http://modell.example.org/x', anfrage('{"text":"A"}'));
		await f('http://modell.example.org/x', anfrage('{"text":"B"}'));
		expect(echt).toHaveBeenCalledTimes(2);
	});

	it('Status 500 wird nicht gespeichert', async () => {
		const echt = vi.fn(async () => new Response('kaputt', { status: 500 }));
		const f = zwischengespeichertesFetch(ordner, echt as unknown as typeof fetch);
		const a = await f('http://modell.example.org/x', anfrage('{"text":"A"}'));
		expect(a.status).toBe(500);
		await f('http://modell.example.org/x', anfrage('{"text":"A"}'));
		expect(echt).toHaveBeenCalledTimes(2);
		expect(await readdir(ordner)).toHaveLength(0);
	});
});
