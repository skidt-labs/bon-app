import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { pdfVerarbeiten, pdfTextAus } from './pdf';

/**
 * Mit ECHTEM Poppler — hinter RUN_PDF_TESTS=1. Der Server hat kein Poppler; ausgefuehrt in
 * einem Wegwerf-Container mit `poppler-utils` und `qpdf` (fuer das verschluesselte PDF):
 *
 *   docker run --rm -m 512m -v "$PWD":/app -w /app node:22-bookworm-slim sh -c \
 *     'apt-get update -qq && apt-get install -y -qq poppler-utils qpdf >/dev/null && \
 *      RUN_PDF_TESTS=1 npx vitest run src/lib/server/einlesen/pdf.real.test.ts'
 *
 * Die PDFs entstehen hier im Test — ein kleiner Schreiber fuer Text-Seiten, keine echten Bons.
 */
const AUS = process.env.RUN_PDF_TESTS !== '1';

/** Ein gueltiges PDF mit je einer Textseite pro Eintrag (Helvetica, Zeilen untereinander). */
function textPdf(seiten: string[][], masse: [number, number] = [420, 820]): Buffer {
	const objekte: string[] = [];
	const seitenIds = seiten.map((_, i) => 4 + i * 2);
	objekte[1] = '<< /Type /Catalog /Pages 2 0 R >>';
	objekte[2] = `<< /Type /Pages /Kids [${seitenIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${seiten.length} >>`;
	objekte[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
	seiten.forEach((zeilen, i) => {
		const inhalt = `BT /F1 14 Tf 40 780 Td 18 TL ${zeilen.map((z) => `(${z}) '`).join(' ')} ET`;
		objekte[seitenIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${masse[0]} ${masse[1]}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${seitenIds[i] + 1} 0 R >>`;
		objekte[seitenIds[i] + 1] = `<< /Length ${inhalt.length} >>\nstream\n${inhalt}\nendstream`;
	});
	let out = '%PDF-1.4\n';
	const lagen: number[] = [];
	for (let n = 1; n < objekte.length; n++) {
		lagen[n] = out.length;
		out += `${n} 0 obj\n${objekte[n]}\nendobj\n`;
	}
	const xref = out.length;
	out += `xref\n0 ${objekte.length}\n0000000000 65535 f \n`;
	for (let n = 1; n < objekte.length; n++) out += `${String(lagen[n]).padStart(10, '0')} 00000 n \n`;
	out += `trailer\n<< /Size ${objekte.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}

const BON = ['Testmarkt Musterstadt', 'BUTTER 1,99', 'MILCH 1,09', 'SUMME 3,08', '06.11.2026 12:00'];

describe.skipIf(AUS)('pdf.ts mit echtem Poppler', () => {
	it('Textebene und Bild eines einseitigen E-Bons', async () => {
		const r = await pdfVerarbeiten(textPdf([BON]));
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.seiten).toBe(1);
		expect(r.text).toContain('SUMME 3,08');
		const m = await sharp(r.bild).metadata();
		expect(m.width).toBeGreaterThan(700);
		expect(m.height).toBeGreaterThan(1500);
	});

	it('zwei Seiten untereinander', async () => {
		const r = await pdfVerarbeiten(textPdf([BON, ['Seite zwei', 'SUMME 3,08']]));
		expect(r.ok && r.seiten).toBe(2);
		if (r.ok) expect((await sharp(r.bild).metadata()).height).toBeGreaterThan(3000);
	});

	it('11 Seiten: abgewiesen', async () => {
		expect(await pdfVerarbeiten(textPdf(Array.from({ length: 11 }, () => BON)))).toEqual({ ok: false, grund: 'zu_viele_seiten' });
	});

	it('mit Passwort: abgewiesen', async () => {
		const ordner = mkdtempSync(join(tmpdir(), 'pdf-test-'));
		try {
			writeFileSync(join(ordner, 'a.pdf'), textPdf([BON]));
			execFileSync('qpdf', ['--encrypt', 'geheim', 'geheim', '256', '--', join(ordner, 'a.pdf'), join(ordner, 'b.pdf')]);
			expect(await pdfVerarbeiten(readFileSync(join(ordner, 'b.pdf')))).toEqual({ ok: false, grund: 'passwort' });
		} finally {
			rmSync(ordner, { recursive: true, force: true });
		}
	});

	// Abschlusspruefung 0.14.0, Wichtig 2: eine riesige Seite wird nie gerendert.
	it('riesige Seiten: abgewiesen', async () => {
		expect(await pdfVerarbeiten(textPdf([BON], [11520, 11520]))).toEqual({ ok: false, grund: 'seiten_zu_gross' });
	});

	// Speicher: im Container mit 512 MB (wie bon-matrix) laufen lassen, siehe Kopf.
	it('10 Seiten A4: gerendert, hoechstens 1600 × 8000', async () => {
		const r = await pdfVerarbeiten(textPdf(Array.from({ length: 10 }, () => BON), [595, 842]));
		expect(r.ok && r.seiten).toBe(10);
		if (r.ok) {
			const m = await sharp(r.bild).metadata();
			expect(m.height).toBeLessThanOrEqual(8000);
		}
	}, 60_000);

	it('schmaler 58-mm-Bon: mindestens 1000 px breit', async () => {
		const r = await pdfVerarbeiten(textPdf([BON], [164, 600]));
		expect(r.ok).toBe(true);
		if (r.ok) expect((await sharp(r.bild).metadata()).width).toBeGreaterThanOrEqual(1000);
	});

	it('kaputt: abgewiesen', async () => {
		expect(await pdfVerarbeiten(Buffer.from('%PDF-1.4\nkaputt\n'))).toEqual({ ok: false, grund: 'kaputt' });
	});

	it('pdfTextAus', async () => {
		expect(await pdfTextAus(textPdf([BON]))).toContain('MILCH 1,09');
	});
});
