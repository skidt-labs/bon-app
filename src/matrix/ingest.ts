import { and, eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { receipts } from '$lib/server/db/schema';
import { storeReceiptImage, loescheBilder, istSystemfehler, leseBild, storePdf } from '$lib/server/storage/images';
import { istPdf, pdfVerarbeiten, PDF_GRUND_TEXT, PDF_MAX_BYTES } from '$lib/server/einlesen/pdf';
import { vorabLesen, vorabAnbieter, type VorabLesung } from '$lib/server/einlesen/vorablesen';
import type { Grund } from '$lib/bons/hinweise';
import { enqueueExtraction } from '$lib/server/queue/boss';
import { nutzerZuMatrixId, type MatrixNutzer } from '$lib/server/matrix/links';
import { pgCode, pgConstraint } from '$lib/server/db/fehler';
import { households } from '$lib/server/db/schema';
import { isNotNull } from 'drizzle-orm';
import { zielAusBeschriftung } from './beschriftung';

/**
 * Synapse ist auf `max_upload_size: 512M` konfiguriert (für Dateifreigabe im Team).
 * Das ungeprüft in sharp zu schieben wäre ein Speicherproblem, das den Bot für alle
 * anderen lahmlegt. Ein Handyfoto liegt bei 2-12 MB; 25 MB lässt reichlich Luft und
 * bleibt weit unter dem, was dem Prozess wehtut. Anders als beim App-Upload (12 MB)
 * kommt hier das ORIGINAL an — die App verkleinert im Browser, Matrix nicht.
 */
export const MAX_BILD_BYTES = 25 * 1024 * 1024;

/**
 * Entwurf E4: unter dieser Breite liest Tesseract oft GAR NICHTS, und der Betreiber
 * kann einem Bild nicht ansehen, ob Element es kaputtkomprimiert hat.
 *
 * Gemessen am 2026-09-15, derselbe Bon über zwei Versandwege: als Foto (Galerie)
 * 297 px — kein einziges Feld lesbar; als Datei 1130 px — vollständig. Der
 * Umsetzungsbericht zu Aufgabe 1 hat einen ZWEITEN, unabhängigen Bon über Matrix bei
 * 366 px bereits vollständig gelesen; der Entwurf misst weitere volle Treffer bei
 * 383/395/448 px (Lidl) und 838 px (App-Upload).
 *
 * 350 px liegt zwischen dem EINZIGEN gemessenen Totalausfall (297) und dem
 * NIEDRIGSTEN gemessenen Volltreffer (366) — mit Marge zu beiden Seiten, aber näher
 * am Ausfall: eine Warnung, die sich im Nachhinein als unnötig erweist, kostet den
 * Betreiber eine Zeile Text; ein unbemerkter Leseausfall kostet einen ganzen Bon.
 */
export const MIN_BILD_BREITE_PX = 350;

/**
 * W2b (Korrekturrunde 2): Prüft die vom Absender ANGEKÜNDIGTE Grösse
 * (`content.info.size`), BEVOR überhaupt heruntergeladen wird — `downloadContent`
 * und `crypto.decryptMedia` puffern sonst das komplette Medium in einen `Buffer`,
 * bis zu Synapses `max_upload_size` von 512 MB, bevor diese Funktion hier je zu
 * sehen bekommt, was ankam.
 *
 * Restlücke, bewusst dokumentiert statt verschwiegen: `content.info.size` setzt der
 * SENDENDE Client und ist damit so wenig vertrauenswürdig wie `is_direct` (W2a) — ein
 * von Hand gebautes Ereignis kann eine kleine Zahl behaupten und trotzdem ein
 * riesiges Medium anhängen. Diese Prüfung fängt den ehrlichen Fall (normale Clients,
 * grosse aber harmlose Fotos) VOR dem teuren Download ab; den unehrlichen Fall
 * (gelogene Grösse) fängt weiterhin nur der echte Grössen-Check nach dem Download
 * (unten in `nimmBildAuf`) UND die Speichergrenze (`mem_limit` in `compose.yaml`,
 * W2c) — DAS ist dort der harte Deckel, nicht diese Funktion.
 *
 * `undefined` (Feld fehlt) heisst: wir wissen es nicht, es wird trotzdem geladen —
 * ohne Patches an matrix-bot-sdks `downloadContent` (puffert immer komplett, kein
 * Streaming-Hook nach aussen) liesse sich ein Abbruch mitten im Herunterladen nicht
 * ohne Verrenkungen einbauen.
 */
export function pruefeAngekuendigteGroesse(size: number | undefined): AufnahmeErgebnis | null {
	if (typeof size === 'number' && size > MAX_BILD_BYTES) {
		return { art: 'zu_gross', bytes: size, grenze: MAX_BILD_BYTES };
	}
	return null;
}

export type EingehendesBild = {
	eventId: string;
	senderMatrixId: string;
	roomId: string;
	bytes: Buffer;
	gesendetAm: Date;
	/** 0.16.0: Bildunterschrift (beschriftungAus) — Stichwort und „privat“. null = keine. */
	beschriftung: string | null;
};

/**
 * Was im Chat ankam: ein Foto, ein PDF als Datei (0.14.0) — oder etwas anderes. Ein PDF erkennt
 * der Bot am angekuendigten Typ oder an der Endung; ob es wirklich eines ist, prueft
 * `nimmBildAuf` am Inhalt.
 */
export function anhangArt(inhalt: { msgtype?: string; body?: string; info?: { mimetype?: string } }): 'bild' | 'pdf' | null {
	if (inhalt.msgtype === 'm.image') return 'bild';
	if (inhalt.msgtype === 'm.file' && (inhalt.info?.mimetype === 'application/pdf' || /\.pdf$/i.test(inhalt.body ?? ''))) return 'pdf';
	return null;
}

export type AufnahmeErgebnis =
	// `gruende` (0.14.0): die Lesung beim Annehmen vermisst etwas — die Antwort wird zur Warnung.
	| { art: 'aufgenommen'; receiptId: string; gruende?: Grund[]; haushaltName?: string }
	// Entwurf E4: das Bild ist schmaler als MIN_BILD_BREITE_PX — der Bon wird
	// TROTZDEM gespeichert und eingereiht (nichts wird weggeworfen), aber der
	// Betreiber soll wissen, dass die Auslesung deshalb womöglich nichts findet.
	| { art: 'aufgenommen_zu_klein'; receiptId: string; breite: number; gruende?: Grund[]; haushaltName?: string }
	/** 0.16.0: Stichwort unbekannt, fremd oder zwei verschiedene — nicht eingelesen. */
	| { art: 'falsches_stichwort'; gueltig: string[]; wort: string; mehrdeutig?: true }
	/** 0.16.0: „privat“ in der Unterschrift, Ziel-Rolle Bon-Scanner — nicht eingelesen. */
	| { art: 'scanner_privat' }
	/** Ein PDF, das sich nicht verarbeiten laesst (Passwort, zu viele Seiten, kaputt) — der Satz dazu. */
	| { art: 'pdf_abgelehnt'; satz: string }
	| { art: 'schon_bekannt'; receiptId: string }
	| { art: 'nicht_gekoppelt' }
	| { art: 'zu_gross'; bytes: number; grenze: number }
	| { art: 'kein_bild'; grund: string }
	| { art: 'nicht_eingereiht'; receiptId: string; grund: string }
	| { art: 'fehler'; grund: string };

export type AufnahmeDeps = {
	nutzerZuMatrixId: typeof nutzerZuMatrixId;
	storeReceiptImage: typeof storeReceiptImage;
	enqueueExtraction: typeof enqueueExtraction;
	findeBonZuEreignis: (eventId: string) => Promise<string | null>;
	legeBonAn: (werte: {
		householdId: string;
		uploadedBy: string;
		imagePath: string;
		thumbPath: string;
		source: 'matrix';
		matrixEventId: string;
		pdfPath?: string | null;
		/** 0.16.0: wie bonAnlegen — geteilt, ausser „privat“ stand in der Unterschrift. */
		privat: boolean;
	}) => Promise<string>;
	/** Stichwoerter ALLER Haushalte — nur die Woerter, fuer 'fremd' und die Aehnlichkeit. */
	alleStichwoerter: () => Promise<string[]>;
	markiereFehlgeschlagen: (receiptId: string, grund: string) => Promise<void>;
	loescheBilder: typeof loescheBilder;
	/** 0.14.0: die schnelle Lesung des gespeicherten Bilds; null, wenn sie nicht gelingt. */
	vorab: (bildPfad: string, pdfText: string | null) => Promise<{ lesung: VorabLesung; gruende: Grund[] } | null>;
	pdfVerarbeiten: typeof pdfVerarbeiten;
	storePdf: typeof storePdf;
};

const echteDeps: AufnahmeDeps = {
	nutzerZuMatrixId,
	storeReceiptImage,
	enqueueExtraction,
	loescheBilder,
	pdfVerarbeiten,
	storePdf,
	async vorab(bildPfad, pdfText) {
		// Wie beim Hochladen (api/receipts): das GESPEICHERTE Bild, Fehler heisst ohne Warnung weiter.
		try {
			return await vorabLesen(await leseBild(bildPfad), bildPfad, { ...vorabAnbieter(), pdfText });
		} catch {
			return null;
		}
	},
	async findeBonZuEreignis(eventId) {
		const [zeile] = await db
			.select({ id: receipts.id })
			.from(receipts)
			.where(eq(receipts.matrixEventId, eventId));
		return zeile?.id ?? null;
	},
	async legeBonAn({ privat, ...werte }) {
		const [zeile] = await db
			.insert(receipts)
			.values({ ...werte, sichtbarkeit: privat ? 'privat' : 'geteilt', privatGewuenscht: privat ? true : null })
			.returning({ id: receipts.id });
		return zeile.id;
	},
	async alleStichwoerter() {
		const zeilen = await db.select({ s: households.stichwort }).from(households).where(isNotNull(households.stichwort));
		return zeilen.map((z) => z.s!);
	},
	async markiereFehlgeschlagen(receiptId, grund) {
		await db
			.update(receipts)
			.set({ status: 'failed', failureReason: grund.slice(0, 500) })
			// Nur, solange er noch wartet — siehe bonAlsFehlgeschlagenMarkieren.
			.where(and(eq(receipts.id, receiptId), inArray(receipts.status, ['pending', 'extracting'])));
	}
};

export async function nimmBildAuf(
	bild: EingehendesBild,
	ueberschreibungen: Partial<AufnahmeDeps> = {}
): Promise<AufnahmeErgebnis> {
	const d = { ...echteDeps, ...ueberschreibungen };

	// Zuerst die Idempotenz: billiger als alles andere, und nach einem Neustart der
	// häufigste Fall. Ein Fehler HIER bedeutet nicht "neues Ereignis", sondern "wir
	// wissen es gerade nicht" — nimmBildAuf darf das nicht in einen harmloseren
	// Ausgang umdeuten und schon gar nicht werfen: Aufgabe 5 bekäme sonst gar keine
	// Antwort (kein Text, keine Reaktion, kein Alarm) statt wenigstens 'fehler'. Der
	// technische Grund geht ins Log, nicht als Behauptung in die Antwort.
	let bekannt: string | null;
	try {
		bekannt = await d.findeBonZuEreignis(bild.eventId);
	} catch (err) {
		console.error('[matrix/ingest] Idempotenzprüfung fehlgeschlagen', err);
		return { art: 'fehler', grund: err instanceof Error ? err.message : String(err) };
	}
	if (bekannt) return { art: 'schon_bekannt', receiptId: bekannt };

	// Dann die Zugangskontrolle. Ein nicht gekoppelter Absender löst NICHTS aus —
	// kein Bild auf der Platte, kein Bon, kein Job. Auch hier gilt: ein
	// Datenbankfehler ist kein "nicht gekoppelt" — sonst würde eine Störung einen
	// echten, gekoppelten Nutzer unbemerkt abweisen.
	let nutzer: MatrixNutzer | null;
	let alleStichwoerter: string[];
	try {
		nutzer = await d.nutzerZuMatrixId(bild.senderMatrixId);
		alleStichwoerter = nutzer && bild.beschriftung ? await d.alleStichwoerter() : [];
	} catch (err) {
		console.error('[matrix/ingest] Zugangskontrolle fehlgeschlagen', err);
		return { art: 'fehler', grund: err instanceof Error ? err.message : String(err) };
	}
	if (!nutzer || nutzer.haushalte.length === 0) return { art: 'nicht_gekoppelt' };

	// 0.16.0: Ziel und „privat“ aus der Bildunterschrift — VOR dem Speichern: was nicht
	// eingelesen wird, hinterlaesst auch kein Bild auf der Platte.
	const ziel = zielAusBeschriftung(bild.beschriftung, nutzer.haushalte, alleStichwoerter);
	if (ziel.art !== 'ok') {
		const gueltig = nutzer.haushalte.flatMap((h) => (h.stichwort ? [h.stichwort] : []));
		if (ziel.art === 'mehrdeutig') return { art: 'falsches_stichwort', gueltig, wort: '', mehrdeutig: true };
		return { art: 'falsches_stichwort', gueltig, wort: ziel.art === 'fremd' ? ziel.stichwort : ziel.wort };
	}
	const haushalt = nutzer.haushalte.find((h) => h.householdId === ziel.householdId)!;
	if (ziel.privat && haushalt.rolle === 'bon_scanner') return { art: 'scanner_privat' };
	const nennt = nutzer.haushalte.length > 1 ? { haushaltName: haushalt.name } : {};

	if (bild.bytes.byteLength > MAX_BILD_BYTES) {
		return { art: 'zu_gross', bytes: bild.bytes.byteLength, grenze: MAX_BILD_BYTES };
	}

	// 0.14.0: ein E-Bon als PDF — gerendert laeuft er wie ein Foto (einlesen/pdf.ts).
	const istEinPdf = istPdf(bild.bytes);
	if (istEinPdf && bild.bytes.byteLength > PDF_MAX_BYTES) {
		return { art: 'zu_gross', bytes: bild.bytes.byteLength, grenze: PDF_MAX_BYTES };
	}
	const pdf = istEinPdf ? await d.pdfVerarbeiten(bild.bytes) : null;
	if (pdf && !pdf.ok) return { art: 'pdf_abgelehnt', satz: PDF_GRUND_TEXT[pdf.grund] };

	let pfade: { imagePath: string; thumbPath: string; width: number };
	try {
		pfade = pdf?.ok
			? await d.storeReceiptImage(pdf.bild, bild.gesendetAm, pdf.ersteSeite)
			: await d.storeReceiptImage(bild.bytes, bild.gesendetAm);
	} catch (err) {
		// W4 (Korrekturrunde 2): Zwei ganz verschiedene Ursachen landeten hier bisher
		// im selben Topf. `storeReceiptImage` schreibt zwei Dateien (Original,
		// Vorschaubild) UND lässt sharp zweimal dekodieren — eine volle Platte
		// (ENOSPC) lässt `writeFile` genauso scheitern wie ein kaputtes Bild sharp
		// scheitern lässt. Beide endeten als 'kein_bild', und der Nutzer bekam "das
		// sieht nicht nach einem lesbaren Bild aus" — eine Behauptung über SEINEN
		// Fehler, obwohl bei ENOSPC unserer vorliegt. Node-Dateisystemfehler tragen
		// einen `.code` wie 'ENOSPC'/'EACCES'/'EROFS'; ein sharp-Dekodierfehler ist ein
		// gewöhnlicher `Error` ohne dieses Feld — das unterscheidet zuverlässig
		// zwischen "unser Speicher" und "sein Bild".
		// Die Pruefung ist seit Sammelfassung N2 dieselbe wie beim Hochladen: istSystemfehler in storage/images.ts.
		if (istSystemfehler(err)) {
			console.error('[matrix/ingest] Bildspeicherung fehlgeschlagen (Systemfehler, kein Bildproblem)', err);
			return { art: 'fehler', grund: err instanceof Error ? err.message : String(err) };
		}
		// sharp wirft hier, wenn es kein Bild ist oder es kaputt ist. Kein Bon, kein
		// Job — und der Anrufer sagt dem Nutzer, was los ist.
		console.error('[matrix/ingest] Bild unbrauchbar', err);
		return { art: 'kein_bild', grund: err instanceof Error ? err.message : String(err) };
	}

	let pdfPath: string | null = null;
	if (pdf?.ok) {
		try {
			pdfPath = await d.storePdf(bild.bytes, bild.gesendetAm);
		} catch (err) {
			await d.loescheBilder([pfade.imagePath, pfade.thumbPath]);
			console.error('[matrix/ingest] PDF-Speicherung fehlgeschlagen', err);
			return { art: 'fehler', grund: err instanceof Error ? err.message : String(err) };
		}
	}

	// 0.14.0: einmal schnell lesen — fehlt die Endsumme o. ae., warnt die Antwort. VOR dem
	// Anlegen (wie beim Hochladen): stuende der Bon waehrend der bis zu 15 s schon in der
	// Datenbank, liesse ein Neustart des Bots ihn ohne Auftrag auf `pending` zurueck — das
	// erneut zugestellte Ereignis endet in `schon_bekannt` (Abschlusspruefung 0.14.0, Wichtig 1).
	const gelesen = await d.vorab(pfade.imagePath, pdf?.ok ? pdf.text : null).catch(() => null);
	const gruende = gelesen?.gruende.length ? { gruende: gelesen.gruende } : {};

	let receiptId: string;
	try {
		receiptId = await d.legeBonAn({
			householdId: haushalt.householdId,
			privat: ziel.privat,
			uploadedBy: nutzer.userId,
			imagePath: pfade.imagePath,
			thumbPath: pfade.thumbPath,
			source: 'matrix',
			matrixEventId: bild.eventId,
			...(pdfPath ? { pdfPath } : {})
		});
	} catch (err) {
		// Sammelfassung 4.2: Der Bon ist nicht angelegt — auf die gerade abgelegten Dateien zeigt
		// keine Zeile, auch beim Ereignis-Konflikt nicht (der schnellere Aufruf hat seine eigenen
		// gespeichert). Ohne dieses Loeschen blieben sie verwaist liegen; einen Aufraeumer im
		// Hintergrund gibt es bewusst nicht (Entscheidung 07.10.2026). loescheBilder wirft nie.
		await d.loescheBilder([pfade.imagePath, pfade.thumbPath, ...(pdfPath ? [pdfPath] : [])]);
		// Wettlauf: ein zweiter, gleichzeitiger Aufruf für DASSELBE Ereignis (z. B.
		// ein erneut zugestelltes /sync nach einem Neustart) kann hier ankommen,
		// obwohl findeBonZuEreignis oben noch nichts fand — der andere Aufruf hat
		// seinen INSERT nur schneller committet. Der Unique-Constraint auf
		// matrix_event_id verhindert den Doppel-Bon auf Datenbankebene; ohne diese
		// Sonderbehandlung würde das hier als 'fehler' gemeldet, Aufgabe 5 antwortete
		// mit "bitte erneut versuchen", der Nutzer schickte das Foto NOCHMAL mit
		// einer NEUEN Ereignis-ID — und genau der Doppel-Bon entstünde, den der
		// Idempotenz-Schlüssel eigentlich verhindern soll.
		if (istEreignisKonflikt(err)) {
			let vorhanden: string | null;
			try {
				vorhanden = await d.findeBonZuEreignis(bild.eventId);
			} catch (nachschlagFehler) {
				console.error(
					'[matrix/ingest] Nachschlagen nach Ereignis-Konflikt fehlgeschlagen',
					nachschlagFehler
				);
				return {
					art: 'fehler',
					grund:
						nachschlagFehler instanceof Error ? nachschlagFehler.message : String(nachschlagFehler)
				};
			}
			// Kann in der Theorie leer bleiben (Constraint hat ausgelöst, die fremde
			// Transaktion ist aber noch nicht sichtbar) — dann ehrlich 'fehler' statt
			// eine Bon-ID zu erfinden. Fällt unten durch.
			if (vorhanden) return { art: 'schon_bekannt', receiptId: vorhanden };
		}
		// W4 (Korrekturrunde 2): bisher ohne console.error — der einzige Fehlergrund in
		// dieser Funktion, der spurlos blieb (keine Log-Zeile, keine DB-Zeile, kein
		// Alarm; die Antwort an den Nutzer nennt den technischen Grund bewusst nicht).
		console.error('[matrix/ingest] Bon anlegen fehlgeschlagen', err);
		return { art: 'fehler', grund: err instanceof Error ? err.message : String(err) };
	}

	try {
		if (gelesen) await d.enqueueExtraction(receiptId, { vorab: gelesen.lesung });
		else await d.enqueueExtraction(receiptId);
	} catch (err) {
		// Der Bon EXISTIERT samt Bild. Fehlgeschlagen ist nur der Hintergrundauftrag,
		// und den bringt ein erneutes Aufnehmen nicht zurück — es erzeugte nur einen
		// Doppel-Bon. Sichtbar über Status `failed` im Posteingang — SOFERN das
		// folgende markiereFehlgeschlagen selbst durchläuft (W3, Korrekturrunde 2:
		// vorher ein leerer, protokollloser catch — scheitert ausgerechnet dieses
		// UPDATE, z. B. weil dieselbe nicht erreichbare Datenbank auch pg-boss lahmlegt,
		// blieb der Bon auf 'pending' stehen, während die Antwort behauptete, er stehe
		// als 'failed' im Posteingang; siehe die entschärfte Antwort in antworten.ts).
		const grund = err instanceof Error ? err.message : String(err);
		await d.markiereFehlgeschlagen(receiptId, grund).catch((markierFehler) => {
			console.error(
				'[matrix/ingest] Bon konnte nicht als fehlgeschlagen markiert werden — bleibt auf "pending" stehen',
				markierFehler
			);
		});
		return { art: 'nicht_eingereiht', receiptId, grund };
	}

	// Entwurf E4: die Breite entscheidet, ob Tesseract später überhaupt etwas lesen
	// kann — der Bon ist an dieser Stelle bereits gespeichert und eingereiht, das
	// hier ändert daran nichts, nur die Antwort an den Nutzer wird eine andere.
	// Bei einem PDF waehlt der Renderer die Breite, nicht Element — der Rat „ueber das
	// Datei-Symbol schicken“ waere dort Unsinn (Abschlusspruefung 0.14.0, Klein 6).
	if (!pdf && pfade.width < MIN_BILD_BREITE_PX) {
		return { art: 'aufgenommen_zu_klein', receiptId, breite: pfade.width, ...gruende, ...nennt };
	}
	return { art: 'aufgenommen', receiptId, ...gruende, ...nennt };
}

/**
 * Erkennt die Verletzung des Unique-Constraints auf `matrix_event_id` (Postgres
 * SQLSTATE 23505) am Namen des Constraints — dasselbe Muster wie
 * `eindeutigkeitsGrund()` in `pairing.ts`. Jede andere 23505 (z. B. ein anderer
 * Constraint) ist KEIN Ereignis-Konflikt und fällt durch auf 'fehler'.
 * N1 (Sammelfassung 0.11.0): auch hinter `DrizzleQueryError` (db/fehler.ts).
 */
function istEreignisKonflikt(err: unknown): boolean {
	return pgCode(err) === '23505' && pgConstraint(err) === 'receipts_matrix_event_id_unique';
}
