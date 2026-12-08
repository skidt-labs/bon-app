import { describe, it, expect } from 'vitest';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

/**
 * Messlauf der Erkennung (Entwurf 2026-12-07-erkennung-optimieren, §2) — hinter
 * RUN_ERKENNUNGSPROBE=1, damit er nie in der Suite mitläuft. Er LIEST NUR (Transaktion
 * `read only`), fragt das Modell über einen Zwischenspeicher und gibt NUR Zähler aus:
 *
 *   RUN_ERKENNUNGSPROBE=1 ERKENNUNG_SPEICHER=/root/erkennung-speicher \
 *     DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon" \
 *     npx vitest run src/lib/server/erkennung/messlauf.run.test.ts
 *
 * Bericht zusätzlich als Datei: ERKENNUNG_BERICHT=<pfad>.
 * Pflicht: ERKENNUNG_HAUSHALT (Haushalts-Id).
 * Optional: ERKENNUNG_MODELL (sonst EXTRACTION_MODEL aus der .env),
 * ERKENNUNG_WEG=bild (Foto statt OCR-Text ans Modell; RECEIPT_DIR muss auf den Host-Ordner zeigen).
 *
 * Je Bon: ocr_text und ocr_zeilen des jüngsten Leselaufs → Vorprüfung → Modell →
 * nachbearbeiten → Kategorien aus dem Gedächtnis (nur Regeln, die VOR der Bestätigung des
 * Bons entstanden) → Regel B → Vergleich mit dem Bestätigten.
 */
const AUS = process.env.RUN_ERKENNUNGSPROBE !== '1';

describe.skipIf(AUS)('Messlauf der Erkennung über die bestätigten Bons', () => {
	it(
		'zählt, was die Erkennung heute aus den bestätigten Bons machen würde',
		async () => {
			// .env nur ergänzen (DATABASE_URL von der Kommandozeile bleibt) — der Worker liest sie genauso.
			process.loadEnvFile?.('.env');
			const speicher = process.env.ERKENNUNG_SPEICHER;
			if (!speicher) throw new Error('ERKENNUNG_SPEICHER fehlt (Ordner außerhalb des Repos, 0700)');

			// Erst hier laden: ohne RUN_ERKENNUNGSPROBE soll die Datei keine Verbindung aufbauen.
			const { db } = await import('$lib/server/db');
			const { receipts, receiptItems, extractionRuns, households } = await import('$lib/server/db/schema');
			const { konfigAusEnv, textZielAus } = await import('$lib/server/extraction/index');
			const { frageTextModell } = await import('$lib/server/extraction/ocr-text-provider');
			const { pruefeOcrQualitaet } = await import('$lib/server/ocr/qualitaet');
			const { nachbearbeiten } = await import('$lib/server/extraction/nachbearbeitung');
			const { ordneAusGedaechtnis, echteKaskadeDeps } = await import('$lib/server/kategorien/kaskade');
			const { autoBestaetigbar } = await import('$lib/server/bons/autoBestaetigen');
			const { haendlerBekannt } = await import('$lib/server/extraction/haendler-angleichen');
			const { vergleiche, messBericht } = await import('./vergleich');
			const { zwischengespeichertesFetch } = await import('./zwischenspeicher');
			const { parseBonZeit } = await import('$lib/server/zeit');
			type BonMessung = import('./vergleich').BonMessung;
			type OcrZeileKurz = import('$lib/server/ocr/anbieter').OcrZeileKurz;

			const konfig = konfigAusEnv();
			const ziel = {
				...textZielAus({ ...konfig, model: process.env.ERKENNUNG_MODELL ?? konfig.model }),
				fetchImpl: zwischengespeichertesFetch(speicher, fetch)
			};

			// ERKENNUNG_WEG=bild (Modellvergleich, Task 9): das Foto geht ans Modell statt des OCR-Texts.
			// Gleicher Puffer, gleiche Nachbearbeitung — nur ohne OCR (keine Randpreise, keine Vorprüfung).
			const bildweg = process.env.ERKENNUNG_WEG === 'bild';
			const { createOpenAiCompatProvider } = await import('$lib/server/extraction/openai-compat');
			const { leseBild } = await import('$lib/server/storage/images');
			const bildAnbieter = createOpenAiCompatProvider({
				baseUrl: ziel.baseUrl,
				apiKey: ziel.apiKey,
				model: ziel.model,
				timeoutMs: ziel.timeoutMs,
				fetchImpl: ziel.fetchImpl
			});

			const daten = await db.transaction(async (tx) => {
				await tx.execute(sql`set transaction read only`);
				const haushaltId = process.env.ERKENNUNG_HAUSHALT;
				if (!haushaltId) throw new Error('ERKENNUNG_HAUSHALT fehlt (Haushalts-Id)');
				const [haushalt] = await tx.select({ id: households.id }).from(households).where(eq(households.id, haushaltId));
				if (!haushalt) throw new Error('Haushalt nicht gefunden');
				const bons = await tx
					.select({
						id: receipts.id,
						imagePath: receipts.imagePath,
						merchantId: receipts.merchantId,
						merchantNameRaw: receipts.merchantNameRaw,
						purchasedAt: receipts.purchasedAt,
						totalGrossCents: receipts.totalGrossCents,
						confirmedAt: receipts.confirmedAt,
						privatGewuenscht: receipts.privatGewuenscht,
						vermutetesOriginalId: receipts.vermutetesOriginalId
					})
					.from(receipts)
					.where(and(eq(receipts.householdId, haushalt.id), eq(receipts.status, 'confirmed'), isNull(receipts.verworfenAm)));
				const ids = bons.map((b) => b.id);
				if (ids.length === 0) return { haushaltId: haushalt.id, bons: [], alle: bons };
				const laeufe = await tx
					.select({ receiptId: extractionRuns.receiptId, ocrText: extractionRuns.ocrText, ocrZeilen: extractionRuns.ocrZeilen })
					.from(extractionRuns)
					.where(inArray(extractionRuns.receiptId, ids))
					.orderBy(desc(extractionRuns.createdAt));
				const juengster = new Map<string, (typeof laeufe)[number]>();
				for (const l of laeufe) if (!juengster.has(l.receiptId)) juengster.set(l.receiptId, l);
				const positionen = await tx
					.select({
						receiptId: receiptItems.receiptId,
						lineType: receiptItems.lineType,
						rawText: receiptItems.rawText,
						totalPriceCents: receiptItems.totalPriceCents,
						quantity: receiptItems.quantity,
						categoryId: receiptItems.categoryId
					})
					.from(receiptItems)
					.where(inArray(receiptItems.receiptId, ids))
					.orderBy(receiptItems.receiptId, receiptItems.lineNo);
				return {
					haushaltId: haushalt.id,
					alle: bons,
					bons: bons
						.map((b) => ({ ...b, lauf: juengster.get(b.id), items: positionen.filter((p) => p.receiptId === b.id) }))
						.filter((b) => typeof b.lauf?.ocrText === 'string')
				};
			});

			const messungen: BonMessung[] = [];
			for (const bon of daten.bons) {
				const start = Date.now();
				const sekunden = () => (Date.now() - start) / 1000;
				const text = bon.lauf!.ocrText!;
				const qualitaet = pruefeOcrQualitaet(text);
				if (!bildweg && !qualitaet.brauchbar) {
					messungen.push({ brauchbar: false, sekunden: sekunden() });
					continue;
				}
				let antwort;
				try {
					antwort = bildweg ? await bildAnbieter.extract(await leseBild(bon.imagePath!)) : await frageTextModell(ziel, text, qualitaet);
				} catch {
					// Keine Fehlermeldung ausgeben: sie könnte Bon-Inhalt tragen. Gezählt wird trotzdem.
					messungen.push({ brauchbar: true, modellFehler: true, sekunden: sekunden() });
					continue;
				}
				// Bekannt ist ein Händler nur von Bons, die VOR diesem bestätigt wurden (keine Selbstbestätigung).
				const bekannteHaendler = daten.alle
					.filter((a) => a.id !== bon.id && a.merchantNameRaw && a.confirmedAt && bon.confirmedAt && a.confirmedAt < bon.confirmedAt)
					.map((a) => a.merchantNameRaw!);
				const { result, problems } = nachbearbeiten(antwort.receipt, {
					bekannteHaendler,
					ocrText: bildweg ? null : text,
					ocrZeilen: bildweg ? null : ((bon.lauf!.ocrZeilen as OcrZeileKurz[] | null) ?? null),
					warnings: antwort.warnings,
					ohneVorpruefung: false,
					now: new Date()
				});
				const { zugeordnet } = await ordneAusGedaechtnis(
					result.items.map((i, n) => ({ id: String(n), rawText: i.rawText, lineType: i.lineType })),
					bon.merchantId,
					daten.haushaltId,
					echteKaskadeDeps(bon.merchantId, daten.haushaltId, { vor: bon.confirmedAt ?? undefined })
				);
				const kat = new Map(zugeordnet.map((z) => [z.itemId, z]));
				const zeilen = result.items.map((i, n) => {
					const z = kat.get(String(n));
					// Ohne Treffer im Gedächtnis entschiede das Modell die Kategorie — gilt als nicht sicher.
					return { ...i, categoryId: z?.categoryId ?? null, confidence: z?.confidence ?? null, categorySource: z?.source ?? ('llm' as const) };
				});
				const purchasedAt = parseBonZeit(result.purchasedAt);
				const auto = autoBestaetigbar(
					{
						reasons: problems,
						vermutetesOriginalId: bon.vermutetesOriginalId,
						totalGrossCents: result.totalGrossCents,
						purchasedAt,
						merchantNameRaw: result.merchantName,
						privatGewuenscht: bon.privatGewuenscht,
						haendlerBekannt: haendlerBekannt(result.merchantName, bekannteHaendler),
						haushaltAn: true
					},
					zeilen
				);
				const vergleich = vergleiche(
					{ totalGrossCents: result.totalGrossCents, purchasedAt, merchantNameRaw: result.merchantName, items: zeilen },
					{ totalGrossCents: bon.totalGrossCents, purchasedAt: bon.purchasedAt, merchantNameRaw: bon.merchantNameRaw, items: bon.items }
				);
				messungen.push({ brauchbar: true, problems, auto, vergleich, sekunden: sekunden() });
			}

			const bericht = messBericht(messungen);
			console.log(`MESSBERICHT ${JSON.stringify(bericht)}`);
			// Vitest verschluckt die Konsole je nach Reporter — der Bericht geht deshalb auch in eine Datei.
			if (process.env.ERKENNUNG_BERICHT) {
				const { writeFile } = await import('node:fs/promises');
				await writeFile(process.env.ERKENNUNG_BERICHT, `${JSON.stringify(bericht, null, 1)}\n`, { mode: 0o600 });
			}
			expect(bericht.bons).toBe(daten.bons.length);
		},
		4 * 60 * 60 * 1000
	);
});
