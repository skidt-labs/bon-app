import { json, error } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { bonAnlegen, bonAlsFehlgeschlagenMarkieren, bonZuUploadSchluessel } from '$lib/server/bons/liste';
import { storeReceiptImage, istSystemfehler, loescheBilder, leseBild, storePdf } from '$lib/server/storage/images';
import { istPdf, pdfVerarbeiten, PDF_GRUND_TEXT } from '$lib/server/einlesen/pdf';
import { vorabLesen, vorabAnbieter, type VorabLesung } from '$lib/server/einlesen/vorablesen';
import type { Grund } from '$lib/bons/hinweise';
import { enqueueExtraction } from '$lib/server/queue/boss';
import { pgCode, pgConstraint } from '$lib/server/db/fehler';
import { mitgliedschaftenLaden } from '$lib/server/haushalt/mitglieder';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';
import type { RequestHandler } from './$types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


const MAX_BYTES = 12 * 1024 * 1024;

/** Ohne Feld der aktive Haushalt; sonst der genannte — nur mit Mitgliedschaft, sonst 403. */
async function zielKontext(userId: string, aktiv: Zugriffskontext, feld: FormDataEntryValue | null): Promise<Zugriffskontext> {
	if (typeof feld !== 'string' || feld === '' || feld === aktiv.haushaltId) return aktiv;
	const m = UUID.test(feld) ? (await mitgliedschaftenLaden(userId)).find((x) => x.householdId === feld) : undefined;
	if (!m) error(403, 'In diesem Haushalt bist du nicht (mehr) Mitglied.');
	return { haushaltId: m.householdId, nutzerId: userId, rolle: m.rolle };
}

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) error(401, 'Nicht angemeldet');

	const form = await request.formData();
	const file = form.get('image');
	if (!(file instanceof File)) error(400, 'Feld "image" fehlt');
	if (file.size === 0) error(400, 'Leere Datei');
	if (file.size > MAX_BYTES) error(413, 'Bild zu groß (max. 12 MB)');

	// 0.16.0: Die Outbox schickt den Haushalt vom AUFNAHMEZEITPUNKT mit — wer offline fotografiert
	// und danach den Haushalt wechselt, soll den Bon trotzdem dort haben, wo er fotografiert hat.
	// Gilt nur, solange man dort Mitglied ist; dann auch mit der Rolle von dort.
	const k = await zielKontext(locals.user.id, locals.zugriff!, form.get('haushalt'));
	const privat = form.get('privat') === '1';
	if (privat && !darf(k, 'privatHochladen')) error(400, 'Als Bon-Scanner kannst du nicht privat hochladen.');

	// Woher der Bon kam. Ein Bon pro Aufruf — mehrere ausgewählte Fotos schickt
	// der Client einzeln durch die Outbox, damit jedes seinen eigenen Job bekommt.
	const rawSource = form.get('source');

	// Abschlusspruefung 0.14.0, Wichtig 3: der Upload dauert mit der Vorab-Lesung bis zu 15 s.
	// Verpasst ein gesperrtes Handy die Antwort, schickt die Outbox dasselbe Foto noch einmal —
	// mit demselben Schluessel. Dann gibt es nur den vorhandenen Bon zurueck, keinen zweiten.
	const rohSchluessel = form.get('upload_id');
	const uploadId = typeof rohSchluessel === 'string' && UUID.test(rohSchluessel) ? rohSchluessel.toLowerCase() : undefined;
	if (uploadId) {
		const vorhanden = await bonZuUploadSchluessel(db, k, uploadId);
		if (vorhanden) return json({ id: vorhanden, queued: true }, { status: 201 });
	}

	const buf = Buffer.from(await file.arrayBuffer());
	// 0.14.0: ein E-Bon als PDF. Gerendert (alle Seiten untereinander) laeuft er danach wie ein
	// Foto; die Textebene geht, wenn brauchbar, statt OCR ans Modell (einlesen/pdf.ts).
	const pdf = istPdf(buf) ? await pdfVerarbeiten(buf) : null;
	if (pdf && !pdf.ok) error(422, PDF_GRUND_TEXT[pdf.grund]);
	const source = rawSource === 'upload' || pdf ? 'upload' : 'camera';
	const bild = pdf?.ok ? pdf.bild : buf;

	// storeReceiptImage wirft einen einfachen Error ohne .code für jedes Bild, das
	// sharp nicht lesen kann (kaputt, abgeschnitten, nicht unterstütztes Format wie
	// HEIC) — sharps Fehlertext ist keine stabile Schnittstelle zum Auswerten, das
	// bleibt weiterhin ein endgültiges 422 (ein erneuter Versuch mit demselben Bild
	// hilft nie).
	//
	// ABER: ein Dateisystemfehler (volle Platte ENOSPC, fehlende Schreibrechte
	// EACCES, ...) sagt nichts über das Bild aus, sondern über UNSERE Infrastruktur.
	// Die Outbox löscht ihre einzige Kopie des Fotos, sobald sie ein 422 sieht
	// (siehe outbox.ts, PERMANENTLY_REJECTED) — ein per ENOSPC ausgelöstes 422 hätte
	// also ein unversehrtes Foto endgültig vernichtet (Befund R03). istSystemfehler()
	// unterscheidet zuverlässig über den Fehlercode, nicht über den Text. 503 statt
	// 500: der Fehler ist voraussichtlich vorübergehend, die Outbox soll das Foto
	// behalten und später erneut versuchen.
	let imagePath: string;
	let thumbPath: string;
	try {
		({ imagePath, thumbPath } = await storeReceiptImage(bild, new Date(), pdf?.ok ? pdf.ersteSeite : undefined));
	} catch (err) {
		if (istSystemfehler(err)) {
			console.error('[api/receipts] Systemfehler beim Speichern des Bilds', err);
			error(503, 'Bild konnte gerade nicht gespeichert werden');
		}
		error(422, 'Bild nicht verarbeitbar');
	}

	let pdfPath: string | null = null;
	if (pdf?.ok) {
		try {
			pdfPath = await storePdf(buf, new Date());
		} catch (err) {
			await loescheBilder([imagePath, thumbPath]);
			if (istSystemfehler(err)) error(503, 'Bild konnte gerade nicht gespeichert werden');
			throw err;
		}
	}

	// 0.14.0 (Entwurf 2026-10-30-warnung-pdf): einmal schnell lesen, solange der Mensch den Bon
	// noch in der Hand hat. Gelesen wird das GESPEICHERTE Bild — genau das liest sonst der
	// Worker, und die Lesung geht in seinen Auftrag. Alles, was schiefgeht, heisst: ohne
	// Warnung weiter wie bisher (vorabLesen faengt Frist und Fehler selbst ab).
	let vorab: VorabLesung | undefined;
	let gruende: Grund[] = [];
	try {
		const r = await vorabLesen(await leseBild(imagePath), imagePath, { ...vorabAnbieter(), pdfText: pdf?.ok ? pdf.text : null });
		if (r) ({ lesung: vorab, gruende } = r);
	} catch (err) {
		console.warn('[api/receipts] Vorab-Lesung nicht moeglich', err instanceof Error ? err.message : err);
	}
	const hinweis = gruende.length > 0 ? { hinweis: { gruende } } : {};

	let id: string;
	try {
		id = await bonAnlegen(db, k, { imagePath, thumbPath, source, pdfPath, privat, ...(uploadId ? { clientUploadId: uploadId } : {}) });
	} catch (err) {
		// Sammelfassung 4.2: ohne Bon-Zeile zeigt nichts auf die gerade gespeicherten Dateien.
		// Der Fehler geht weiter (500) — die Outbox behaelt das Foto und versucht es spaeter.
		await loescheBilder([imagePath, thumbPath, ...(pdfPath ? [pdfPath] : [])]);
		// Dasselbe Foto kam zweimal zugleich an — der andere Aufruf war schneller.
		if (uploadId && pgCode(err) === '23505' && pgConstraint(err) === 'receipts_client_upload_unique') {
			const vorhanden = await bonZuUploadSchluessel(db, k, uploadId);
			if (vorhanden) return json({ id: vorhanden, queued: true }, { status: 201 });
		}
		throw err;
	}

	try {
		if (vorab) await enqueueExtraction(id, { vorab });
		else await enqueueExtraction(id);
	} catch (err) {
		// Der Bon liegt bereits in der Datenbank, nur der Job fehlt. Ohne diese
		// Markierung bliebe er für immer unsichtbar auf "pending" stehen, und ein
		// Wiederholungsversuch des Nutzers erzeugte einen Doppeleintrag.
		const reason = err instanceof Error ? err.message : String(err);
		await bonAlsFehlgeschlagenMarkieren(db, id, reason);
		console.error('[api/receipts] enqueue fehlgeschlagen', err);
		// KEIN 503 mehr. Der Bon liegt samt Bild auf dem Server — ein Fehlerstatus
		// hiesse für die Offline-Warteschlange "später erneut versuchen", und der
		// nächste Durchgang lüde DASSELBE Foto ein zweites Mal hoch: ein Doppel-Bon
		// zusätzlich zur Karteileiche. Was hier fehlgeschlagen ist, ist der
		// Hintergrundauftrag, und den bringt ein erneuter Upload nicht zurück.
		// 201 mit `queued: false` sagt stattdessen die Wahrheit: angekommen, aber die
		// Auswertung läuft nicht an. Sichtbar bleibt es über den Status `failed` im
		// Posteingang — überleben und markieren, nicht verwerfen.
		return json({ id, queued: false, ...hinweis }, { status: 201 });
	}

	return json({ id, queued: true, ...hinweis }, { status: 201 });
};
