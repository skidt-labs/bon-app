import { describe, it } from 'vitest';
import { reihenProbe, modellVergleich, type ModellVergleich } from './pruefstand';
import { frischeBons } from './pruefstand.bestand';
import { modellText, type Kasten } from '$lib/bons/reihen';

/**
 * Pruefstand der Neigungskorrektur gegen den Bestand (Entwurf 2026-12-03-neigung) — hinter
 * RUN_PRUEFSTAND=1. LIEST NUR (`read only`), liest die gespeicherten Bilder nur und gibt NUR
 * Zaehler aus. Die Ecken kommen frisch aus einem OCR-Dienst mit `ecken` (seit 0.15.0); fuer
 * Messungen vor dem Einspielen ein Wegwerf-Container mit dem vorhandenen Abbild:
 *
 *   docker run -d --rm --name bon-paddleocr-pruefstand -m 4g -p 127.0.0.1:58800:8000 \
 *     -v bon_paddleocr_models:/root/.paddleocr -v "$PWD/paddleocr/app.py:/app/app.py:ro" bon-paddleocr:dev
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon" RUN_PRUEFSTAND=1 \
 *     PRUEF_BILDER=data/receipts PADDLE_PROBE_URL=http://127.0.0.1:58800 \
 *     npx vitest run src/lib/server/ocr/pruefstand.run.test.ts --silent=false
 *
 * Messung 03.12.2026 (Schieflage-Probe, gespeicherte Kaesten ohne Ecken, grob geschaetzt):
 * 175 von 222 Paaren in einer Reihe, mit wahrer Neigung 208.
 */
const AUS = process.env.RUN_PRUEFSTAND !== '1';
/**
 * Dazu RUN_MODELLPROBE=1 (Umgebung aus .env: `set -a; . ./.env; set +a`): jeder Bon geht
 * je Format zweimal durchs produktive Textmodell — „alt“ = Kasten fuer Kasten, Nachbesserung
 * ohne Ecken (wie heute), „neu“ = `modellText` mit Ecken. Danach Randpreise und Mengenzeilen
 * wie im Worker, dann gegen das Bestaetigte gezaehlt. Rund 130 Anfragen, etwa 45 Minuten.
 */
const MODELL = process.env.RUN_MODELLPROBE === '1';

describe.skipIf(AUS)('Pruefstand Neigung ueber die bestaetigten Bons', () => {
	it('Reihen: vorher (ohne Ecken) gegen nachher (mit Ecken)', async () => {
		const { bons, ohneBild, ohneEcken } = await frischeBons();
		console.log(JSON.stringify({ bestaetigt: bons.length + ohneBild, ohneBild, ohneEcken, ...reihenProbe(bons) }, null, 1));
		if (!MODELL) return;

		const { konfigAusEnv, textZielAus } = await import('$lib/server/extraction');
		const { frageTextModell } = await import('$lib/server/extraction/ocr-text-provider');
		const { pruefeOcrQualitaet } = await import('./qualitaet');
		const { randPreiseAnwenden } = await import('$lib/server/extraction/randpreise');
		const { mengenzeilenAnwenden } = await import('$lib/server/extraction/mengenzeilen');
		const ziel = textZielAus(konfigAusEnv(process.env));

		const leer = (): ModellVergleich & { fehler: number; sekunden: number } => ({ paare: 0, preisFalsch: 0, vergessen: 0, erfunden: 0, fehler: 0, sekunden: 0 });
		const ergebnis: Record<string, ReturnType<typeof leer>> = { alt1: leer(), neu1: leer(), alt2: leer(), neu2: leer() };
		for (const lauf of [1, 2]) {
			for (const bon of bons) {
				for (const format of ['alt', 'neu'] as const) {
					const kaesten: Kasten[] = format === 'alt' ? bon.kaesten.map(({ text, box }) => ({ text, box })) : bon.kaesten;
					const text = format === 'alt' ? kaesten.map((k) => k.text).join('\n') : modellText(kaesten);
					const z = ergebnis[`${format}${lauf}`];
					const start = Date.now();
					try {
						const antwort = await frageTextModell(ziel, text, pruefeOcrQualitaet(text));
						let items = antwort.receipt.items;
						items = randPreiseAnwenden(items, kaesten).items;
						items = mengenzeilenAnwenden(items, kaesten).items;
						const v = modellVergleich(items, bon.positionen);
						z.paare += v.paare;
						z.preisFalsch += v.preisFalsch;
						z.vergessen += v.vergessen;
						z.erfunden += v.erfunden;
					} catch {
						z.fehler++;
					}
					z.sekunden += Math.round((Date.now() - start) / 1000);
				}
			}
			console.log(JSON.stringify({ lauf, alt: ergebnis[`alt${lauf}`], neu: ergebnis[`neu${lauf}`] }));
		}
	}, 4 * 3600_000);
});
