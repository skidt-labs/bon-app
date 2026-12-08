import { error } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { db } from '$lib/server/db';
import { bonLaden } from '$lib/server/bons/liste';
import { receiptPathFor } from '$lib/server/storage/images';
import type { RequestHandler } from './$types';

/**
 * „PDF herunterladen“ (0.14.0): das hochgeladene PDF eines E-Bons. Sichtbarkeit wie beim Bild
 * (`bonLaden` = `sichtbareBons`). Als Anhang und ohne Sniffing — ein PDF wird nie in unserer
 * Seite dargestellt, und kein Browser soll aus der Datei etwas anderes machen.
 */
export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401, 'Nicht angemeldet');
	const bon = await bonLaden(db, locals.zugriff!, params.id);
	if (!bon || !bon.pdfPath) error(404, 'Kein PDF zu diesem Bon');
	let buf: Buffer;
	try {
		buf = await readFile(receiptPathFor(bon.pdfPath));
	} catch (err) {
		if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') error(404, 'PDF-Datei nicht auffindbar');
		console.error('[receipts/pdf] PDF nicht lesbar', err);
		error(503, 'PDF derzeit nicht lesbar');
	}
	const tag = (bon.purchasedAt ?? bon.createdAt).toISOString().slice(0, 10);
	return new Response(new Uint8Array(buf), {
		headers: {
			'content-type': 'application/pdf',
			'content-disposition': `attachment; filename="bon-${tag}.pdf"`,
			'x-content-type-options': 'nosniff',
			'cache-control': 'private, max-age=0'
		}
	});
};
