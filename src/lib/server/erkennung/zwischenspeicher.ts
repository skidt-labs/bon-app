import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Messlauf: Modellantworten je Anfrage-Body zwischenspeichern (der Body enthält Modell, Prompt,
 * Schema und OCR-Text). Änderungen nur an der Nachbearbeitung brauchen dann keinen Modellaufruf.
 * Der Ordner liegt außerhalb des Repos; Dateien 0600, denn sie enthalten Bon-Inhalte.
 */
export function zwischengespeichertesFetch(verzeichnis: string, echt: typeof fetch): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const body = init?.body;
		if (typeof body !== 'string') return echt(input, init);
		const datei = join(verzeichnis, `${createHash('sha256').update(body).digest('hex')}.json`);
		try {
			const gespeichert = JSON.parse(await readFile(datei, 'utf8')) as { status: number; body: string };
			return new Response(gespeichert.body, { status: gespeichert.status, headers: { 'content-type': 'application/json' } });
		} catch {
			// kein Treffer (oder unlesbar) → echter Aufruf
		}
		const antwort = await echt(input, init);
		if (antwort.status !== 200) return antwort;
		const text = await antwort.text();
		await writeFile(datei, JSON.stringify({ status: 200, body: text }), { mode: 0o600 });
		return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
	}) as typeof fetch;
}
