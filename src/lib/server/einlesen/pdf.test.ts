import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { pdfVerarbeiten, pdfTextAus, istPdf, type PdfAufrufer } from './pdf';

const PDF = Buffer.from('%PDF-1.4\n%Attrappe\n');
const seite = (h = 400) => sharp({ create: { width: 300, height: h, channels: 3, background: '#ffffff' } }).png().toBuffer();

/** Ein falscher Poppler: antwortet je Programm wie vorgegeben und merkt sich den Arbeitsordner. */
function poppler(teil: { info?: string | Error; text?: string | Error; seiten?: number; render?: Error; groesse?: [number, number] } = {}) {
	const ordner: string[] = [];
	const aufrufe: { prog: string; args: string[] }[] = [];
	const aufruf: PdfAufrufer = async (prog, args, opts) => {
		ordner.push(opts.cwd);
		aufrufe.push({ prog, args });
		if (prog === 'pdfinfo' && args[0] === '-f') {
			const [w, h] = teil.groesse ?? [595.276, 841.89];
			const n = Number(args[3]);
			return { stdout: Buffer.from(Array.from({ length: n }, (_, i) => `Page ${String(i + 1).padStart(4)} size: ${w} x ${h} pts\n`).join('')) };
		}
		if (prog === 'pdfinfo') {
			if (teil.info instanceof Error) throw teil.info;
			return { stdout: Buffer.from(teil.info ?? `Title: x\nPages:          ${teil.seiten ?? 2}\nEncrypted:      no\n`) };
		}
		if (prog === 'pdftotext') {
			if (teil.text instanceof Error) throw teil.text;
			return { stdout: Buffer.from(teil.text ?? 'Testmarkt Musterstadt\nSUMME 3,08\n') };
		}
		if (teil.render) throw teil.render;
		const n = teil.seiten ?? 2;
		for (let i = 1; i <= n; i++) await writeFile(join(opts.cwd, `seite-${String(i).padStart(String(n).length, '0')}.png`), await seite());
		return { stdout: Buffer.alloc(0) };
	};
	return { aufruf, ordner, aufrufe };
}

describe('istPdf', () => {
	it('erkennt PDFs am Anfang', () => {
		expect(istPdf(PDF)).toBe(true);
		expect(istPdf(Buffer.from('\x89PNG'))).toBe(false);
	});
});

describe('pdfVerarbeiten', () => {
	it('rendert alle Seiten untereinander, liest die Textebene, raeumt auf', async () => {
		const p = poppler({ seiten: 2 });
		const r = await pdfVerarbeiten(PDF, { aufruf: p.aufruf });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.seiten).toBe(2);
		expect(r.text).toContain('SUMME');
		const m = await sharp(r.bild).metadata();
		expect([m.width, m.height]).toEqual([300, 800]);
		expect((await sharp(r.ersteSeite).metadata()).height).toBe(400);
		expect(existsSync(p.ordner[0])).toBe(false);
	});

	// Review Focus 2: feste Argumente, keine Shell, eigener Ordner.
	it('ruft Poppler mit festen Argumenten im eigenen Ordner auf', async () => {
		const p = poppler();
		await pdfVerarbeiten(PDF, { aufruf: p.aufruf });
		expect(p.aufrufe).toEqual([
			{ prog: 'pdfinfo', args: ['eingang.pdf'] },
			{ prog: 'pdfinfo', args: ['-f', '1', '-l', '2', 'eingang.pdf'] },
			{ prog: 'pdftotext', args: ['-layout', 'eingang.pdf', '-'] },
			{ prog: 'pdftoppm', args: ['-r', '145', '-png', 'eingang.pdf', 'seite'] }
		]);
		expect(new Set(p.ordner).size).toBe(1);
		expect(p.ordner[0]).toMatch(/bon-pdf-/);
	});

	it('Passwort: abgewiesen, Ordner weg', async () => {
		const p = poppler({ info: Object.assign(new Error('x'), { stderr: Buffer.from('Command Line Error: Incorrect password\n') }) });
		expect(await pdfVerarbeiten(PDF, { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'passwort' });
		expect(existsSync(p.ordner[0])).toBe(false);
	});

	it('mehr als 10 Seiten: abgewiesen, ohne zu rendern', async () => {
		const p = poppler({ seiten: 11 });
		expect(await pdfVerarbeiten(PDF, { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'zu_viele_seiten' });
		expect(p.aufrufe.map((a) => a.prog)).toEqual(['pdfinfo']);
	});

	// Abschlusspruefung 0.14.0, Wichtig 2: pdftoppm legt die Seite in voller Groesse an — eine
	// angebliche 160 × 160-Zoll-Seite waeren bei 150 dpi rund 1,7 GB je Seite.
	it('riesige Seiten: abgewiesen, ohne zu rendern', async () => {
		const p = poppler({ groesse: [11520, 11520] });
		expect(await pdfVerarbeiten(PDF, { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'seiten_zu_gross' });
		expect(p.aufrufe.map((a) => a.prog)).not.toContain('pdftoppm');
	});

	// Klein 6: ein 58-mm-Bon bei festen 150 dpi waere nur 343 px breit.
	it('schmaler Bon: hohe Aufloesung, gedeckelt bei 450 dpi', async () => {
		const p = poppler({ groesse: [164.4, 600] });
		await pdfVerarbeiten(PDF, { aufruf: p.aufruf });
		expect(p.aufrufe.find((a) => a.prog === 'pdftoppm')?.args.slice(0, 2)).toEqual(['-r', '450']);
	});

	it('sehr lange Seiten: Aufloesung so, dass eine Seite hoechstens 40 Mpx hat', async () => {
		const p = poppler({ groesse: [226.8, 14000] }); // 80 mm breit, ~194 Zoll lang
		await pdfVerarbeiten(PDF, { aufruf: p.aufruf });
		const dpi = Number(p.aufrufe.find((a) => a.prog === 'pdftoppm')?.args[1]);
		expect((226.8 / 72) * dpi * (14000 / 72) * dpi).toBeLessThanOrEqual(40e6);
	});

	// Klein 5: AGB-Seiten einer Rechnung sprengten sonst den Modellkontext.
	it('uebergrosse Textebene zaehlt als keine', async () => {
		const r = await pdfVerarbeiten(PDF, { aufruf: poppler({ text: 'SUMME 1,00\n'.repeat(3000) }).aufruf });
		expect(r.ok && r.text).toBeNull();
	});

	it('kaputt (pdfinfo scheitert): abgewiesen', async () => {
		const p = poppler({ info: Object.assign(new Error('x'), { stderr: Buffer.from('Syntax Error: Couldn\'t find trailer dictionary') }) });
		expect(await pdfVerarbeiten(PDF, { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'kaputt' });
	});

	it('Frist beim Rendern: abgewiesen, Ordner weg', async () => {
		const p = poppler({ render: Object.assign(new Error('timeout'), { killed: true, signal: 'SIGKILL' }) });
		expect(await pdfVerarbeiten(PDF, { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'kaputt' });
		expect(existsSync(p.ordner[0])).toBe(false);
	});

	it('Textebene scheitert oder ist leer: Bild trotzdem, Text null', async () => {
		const a = await pdfVerarbeiten(PDF, { aufruf: poppler({ text: new Error('x') }).aufruf });
		const b = await pdfVerarbeiten(PDF, { aufruf: poppler({ text: ' \n\f ' }).aufruf });
		expect(a.ok && a.text).toBeNull();
		expect(b.ok && b.text).toBeNull();
	});

	it('kein PDF: abgewiesen, ohne Poppler', async () => {
		const p = poppler();
		expect(await pdfVerarbeiten(Buffer.from('kein pdf'), { aufruf: p.aufruf })).toEqual({ ok: false, grund: 'kaputt' });
		expect(p.aufrufe).toEqual([]);
	});

	it('sehr lange Bons werden auf hoechstens 8000 px Hoehe verkleinert', async () => {
		const p = poppler({ seiten: 10 });
		const lang: PdfAufrufer = async (prog, args, opts) => {
			if (prog !== 'pdftoppm') return p.aufruf(prog, args, opts);
			for (let i = 1; i <= 10; i++) {
				await writeFile(join(opts.cwd, `seite-${String(i).padStart(2, '0')}.png`), await sharp({ create: { width: 1200, height: 1700, channels: 3, background: '#fff' } }).png().toBuffer());
			}
			return { stdout: Buffer.alloc(0) };
		};
		const r = await pdfVerarbeiten(PDF, { aufruf: lang });
		expect(r.ok).toBe(true);
		if (r.ok) expect((await sharp(r.bild).metadata()).height).toBeLessThanOrEqual(8000);
	});
});

describe('pdfTextAus', () => {
	it('nur die Textebene, Ordner weg', async () => {
		const p = poppler();
		expect(await pdfTextAus(PDF, { aufruf: p.aufruf })).toContain('SUMME');
		expect(p.aufrufe.map((a) => a.prog)).toEqual(['pdftotext']);
		expect(existsSync(p.ordner[0])).toBe(false);
	});
	it('Fehler: null', async () => {
		expect(await pdfTextAus(PDF, { aufruf: poppler({ text: new Error('x') }).aufruf })).toBeNull();
	});
});
