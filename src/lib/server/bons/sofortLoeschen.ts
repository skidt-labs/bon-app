/**
 * „Neu fotografieren“ / „Verwerfen“ direkt nach dem Hochladen (Entwurf 2026-10-30-warnung-pdf):
 * der gerade geschickte Bon geht SOFORT und endgueltig weg — kein Papierkorb, denn der Mensch
 * hat ihn eben erst geschickt und fotografiert ihn gleich neu.
 *
 * Eng begrenzt, damit daraus kein Hintertuerchen am Papierkorb vorbei wird: nur der eigene
 * Bon, hoechstens 10 Minuten alt, nie bestaetigt und nicht im Papierkorb. Liest der Worker
 * gerade, greift dort der bestehende Schutz (BonNichtMehrOffen): sein Ergebnis wird verworfen.
 */
import { and, eq, gt, isNull, notInArray } from 'drizzle-orm';
import type { db as Db } from '$lib/server/db';
import { receipts } from '$lib/server/db/schema';
import { bonLaden } from '$lib/server/bons/liste';
import { doppelVerweiseLoesen, verwaisteAbhaengige } from '$lib/server/bons/papierkorb';
import { loescheBilder } from '$lib/server/storage/images';
import { statusSperrText } from '$lib/bons/sperrtext';
import type { Zugriffskontext } from '$lib/server/zugriff/kontext';

export const SOFORT_LOESCHEN_MINUTEN = 10;

export type SofortErgebnis = { ok: true } | { ok: false; status: 403 | 404 | 409; meldung: string };

export async function sofortLoeschen(d: typeof Db, k: Zugriffskontext, id: string, jetzt = new Date()): Promise<SofortErgebnis> {
	const bon = await bonLaden(d, k, id);
	if (!bon) return { ok: false, status: 404, meldung: 'Bon nicht gefunden' };
	if (bon.uploadedBy !== k.nutzerId) return { ok: false, status: 403, meldung: 'Nur den eigenen, gerade hochgeladenen Bon.' };
	if (bon.status === 'confirmed' || bon.status === 'verworfen') return { ok: false, status: 409, meldung: statusSperrText(bon.status) };
	// R2a: ein Ziel-Bon ist nie „gerade hochgeladen“ — sein Hochlader ist die absendende Person,
	// und weg zaehlten seine Positionen in keinem Haushalt. Im Ziel entscheidet Annehmen/Ablehnen.
	if (bon.zuordnungId !== null) return { ok: false, status: 409, meldung: 'Dieser Bon kam von einem anderen Haushalt — dort lässt er sich zurücknehmen.' };
	const grenze = new Date(jetzt.getTime() - SOFORT_LOESCHEN_MINUTEN * 60_000);
	if (bon.createdAt <= grenze) return { ok: false, status: 409, meldung: 'Der Bon ist schon länger da – bitte über den Papierkorb.' };

	const weg = await d.transaction(async (tx) => {
		const abhaengige = await tx
			.select({ id: receipts.id, original: receipts.vermutetesOriginalId })
			.from(receipts)
			.where(eq(receipts.vermutetesOriginalId, id));
		// Dieselben Bedingungen noch einmal im DELETE: zwischen Lesen und Loeschen kann ein
		// anderes Fenster bestaetigt haben.
		const geloescht = await tx
			.delete(receipts)
			.where(
				and(
					eq(receipts.id, id),
					eq(receipts.uploadedBy, k.nutzerId),
					gt(receipts.createdAt, grenze),
					notInArray(receipts.status, ['confirmed', 'verworfen']),
					isNull(receipts.zuordnungId)
				)
			)
			.returning({
				imagePath: receipts.imagePath,
				thumbPath: receipts.thumbPath,
				originalImagePath: receipts.originalImagePath,
				originalThumbPath: receipts.originalThumbPath,
				pdfPath: receipts.pdfPath
			});
		const verwaist = verwaisteAbhaengige(abhaengige, new Set(geloescht.length ? [id] : []));
		if (verwaist.length > 0) await doppelVerweiseLoesen(tx as never, verwaist);
		return geloescht;
	});
	if (weg.length === 0) return { ok: false, status: 409, meldung: 'Dieser Bon hat sich gerade geändert. Bitte die Seite neu laden.' };
	// Die Dateien erst nach dem Commit — wie beim Papierkorb.
	await loescheBilder(
		weg.flatMap((b) => [b.imagePath, b.thumbPath, b.originalImagePath, b.originalThumbPath, b.pdfPath].filter((p): p is string => typeof p === 'string'))
	);
	return { ok: true };
}

