/**
 * E-Bons als PDF (Entwurf 2026-10-30-warnung-pdf, „PDF“): ein PDF = ein Bon, auch ueber
 * mehrere Seiten. Poppler rendert die Seiten, `sharp` stellt sie untereinander — danach laeuft
 * der Bon wie ein Foto. Die Textebene (`pdftotext`) geht, wenn brauchbar, statt OCR ans Modell.
 *
 * Sicherheit (Review Focus 2): Poppler laeuft ueber `execFile` OHNE Shell, mit festen
 * Argumenten, in einem eigenen Wegwerf-Ordner, mit Frist und hartem Abbruch. Der Dateiname
 * im Ordner ist immer `eingang.pdf` — nichts vom Hochgeladenen landet in einer Befehlszeile.
 * Der Ordner geht in JEDEM Fall weg (`finally`).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

export const PDF_MAX_BYTES = 12 * 1024 * 1024;
export const PDF_MAX_SEITEN = 10;
const MAX_BREITE = 1600;
const MAX_HOEHE = 8000;
const FRIST = { pdfinfo: 5_000, pdftotext: 10_000, pdftoppm: 20_000 } as const;

/**
 * Grenzen fuers Rendern (Abschlusspruefung 0.14.0, Wichtig 2). pdftoppm legt jede Seite in
 * voller Groesse im Speicher an — die Seitengroesse bestimmt das PDF selbst. Eine angebliche
 * 160 × 160-Zoll-Seite waeren bei 150 dpi rund 1,7 GB. Deshalb: Seiten ueber 30 Zoll Breite
 * oder 200 Zoll Laenge abweisen, die Aufloesung aus der Seitenbreite waehlen (Ziel 1200 px,
 * damit auch ein 58-mm-Bon lesbar breit wird) und so deckeln, dass keine Seite mehr als
 * 40 Mpx hat.
 */
const PUNKTE_JE_ZOLL = 72;
const MAX_SEITE_ZOLL = { breite: 30, hoehe: 200 } as const;
const ZIEL_BREITE_PX = 1200;
const DPI = { min: 36, max: 450 } as const;
const MAX_SEITE_PIXEL = 40_000_000;
/** sharp liest keine Seite, die groesser ist (Vorgabe waeren 268 Mpx). */
const SHARP_PIXEL_GRENZE = 50_000_000;
/** Laengere Textebenen (AGB-Seiten einer Rechnung) gehen nicht ans Modell (Klein 5). */
const MAX_TEXT_ZEICHEN = 20_000;

export type PdfGrund = 'passwort' | 'zu_viele_seiten' | 'seiten_zu_gross' | 'kaputt';

export const PDF_GRUND_TEXT: Record<PdfGrund, string> = {
	passwort: 'Das PDF ist passwortgeschützt.',
	zu_viele_seiten: `Das PDF hat mehr als ${PDF_MAX_SEITEN} Seiten – bitte nur den Bon schicken.`,
	seiten_zu_gross: 'Die Seiten des PDFs sind ungewöhnlich groß – bitte nur den Bon schicken.',
	kaputt: 'Das PDF lässt sich nicht lesen.'
};

export type PdfAufrufer = (
	prog: 'pdfinfo' | 'pdftotext' | 'pdftoppm',
	args: string[],
	opts: { timeoutMs: number; cwd: string }
) => Promise<{ stdout: Buffer }>;

/** Der echte Aufruf: ohne Shell, mit Frist, bei Ablauf SIGKILL. */
export const popplerAufruf: PdfAufrufer = (prog, args, opts) =>
	new Promise((ok, fehler) => {
		execFile(
			prog,
			args,
			{ cwd: opts.cwd, timeout: opts.timeoutMs, killSignal: 'SIGKILL', encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, shell: false },
			(err, stdout, stderr) => (err ? fehler(Object.assign(err, { stderr })) : ok({ stdout }))
		);
	});

export function istPdf(buf: Buffer): boolean {
	return buf.subarray(0, 5).toString('latin1') === '%PDF-';
}

async function imOrdner<T>(pdf: Buffer, arbeit: (ordner: string) => Promise<T>): Promise<T> {
	const ordner = await mkdtemp(join(tmpdir(), 'bon-pdf-'));
	try {
		await writeFile(join(ordner, 'eingang.pdf'), pdf);
		return await arbeit(ordner);
	} finally {
		await rm(ordner, { recursive: true, force: true });
	}
}

/** Leere oder nur aus Leerraum/Seitenvorschub bestehende Textebene zaehlt als keine. */
function textOderNull(stdout: Buffer): string | null {
	const t = stdout.toString('utf8');
	if (t.length > MAX_TEXT_ZEICHEN) return null;
	return t.replace(/[\s\f]+/g, '') === '' ? null : t;
}

/** Die Aufloesung fuer pdftoppm aus der groessten Seite — oder null, wenn eine Seite zu gross ist. */
export function aufloesungFuer(seiten: { breite: number; hoehe: number }[]): number | null {
	const zoll = seiten.map((s) => ({ b: s.breite / PUNKTE_JE_ZOLL, h: s.hoehe / PUNKTE_JE_ZOLL }));
	if (zoll.length === 0 || zoll.some((z) => !(z.b > 0 && z.h > 0) || z.b > MAX_SEITE_ZOLL.breite || z.h > MAX_SEITE_ZOLL.hoehe)) return null;
	const breiteste = Math.max(...zoll.map((z) => z.b));
	const groesste = Math.max(...zoll.map((z) => z.b * z.h));
	const dpi = Math.min(DPI.max, ZIEL_BREITE_PX / breiteste, Math.sqrt(MAX_SEITE_PIXEL / groesste));
	return Math.max(DPI.min, Math.floor(dpi));
}

/** Je Seite „Page    n size: W x H pts“ aus `pdfinfo -f 1 -l n`. */
function seitenGroessen(info: string): { breite: number; hoehe: number }[] {
	return [...info.matchAll(/^Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/gm)].map((m) => ({ breite: Number(m[1]), hoehe: Number(m[2]) }));
}

/**
 * Hoechstens EIN Rendern gleichzeitig je Prozess — mehrere grosse PDFs auf einmal sollen den
 * Speicher nicht vervielfachen (bon-matrix hat 512 MB).
 */
let reihe: Promise<unknown> = Promise.resolve();
function einzeln<T>(f: () => Promise<T>): Promise<T> {
	const p = reihe.then(f, f);
	reihe = p.then(
		() => undefined,
		() => undefined
	);
	return p;
}

async function text(aufruf: PdfAufrufer, ordner: string): Promise<string | null> {
	try {
		return textOderNull((await aufruf('pdftotext', ['-layout', 'eingang.pdf', '-'], { timeoutMs: FRIST.pdftotext, cwd: ordner })).stdout);
	} catch {
		return null;
	}
}

/** Die Seiten untereinander auf weissem Grund, hoechstens 1600 breit und 8000 hoch. */
async function stapeln(seiten: Buffer[]): Promise<Buffer> {
	const lies = (b: Buffer) => sharp(b, { limitInputPixels: SHARP_PIXEL_GRENZE });
	const masse = await Promise.all(seiten.map((s) => lies(s).metadata()));
	const breite = Math.min(MAX_BREITE, Math.max(...masse.map((m) => m.width ?? 1)));
	const angepasst = await Promise.all(
		seiten.map((s) => lies(s).resize({ width: breite, withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true }))
	);
	const hoehe = angepasst.reduce((h, a) => h + a.info.height, 0);
	let y = 0;
	const lagen = angepasst.map((a) => {
		const lage = { input: a.data, top: y, left: 0 };
		y += a.info.height;
		return lage;
	});
	const ganz = await sharp({ create: { width: breite, height: hoehe, channels: 3, background: '#ffffff' } })
		.composite(lagen)
		.png()
		.toBuffer();
	return hoehe > MAX_HOEHE ? sharp(ganz, { limitInputPixels: false }).resize({ height: MAX_HOEHE, fit: 'inside' }).png().toBuffer() : ganz;
}

export async function pdfVerarbeiten(
	pdf: Buffer,
	deps: { aufruf?: PdfAufrufer } = {}
): Promise<{ ok: true; bild: Buffer; ersteSeite: Buffer; seiten: number; text: string | null } | { ok: false; grund: PdfGrund }> {
	if (!istPdf(pdf)) return { ok: false, grund: 'kaputt' };
	const aufruf = deps.aufruf ?? popplerAufruf;
	return einzeln(() => imOrdner(pdf, async (ordner) => {
		let info: string;
		try {
			info = (await aufruf('pdfinfo', ['eingang.pdf'], { timeoutMs: FRIST.pdfinfo, cwd: ordner })).stdout.toString('utf8');
		} catch (err) {
			const stderr = String((err as { stderr?: Buffer | string }).stderr ?? '');
			return { ok: false, grund: /password/i.test(stderr) ? 'passwort' : 'kaputt' } as const;
		}
		const seiten = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? 0);
		if (seiten < 1) return { ok: false, grund: 'kaputt' } as const;
		if (seiten > PDF_MAX_SEITEN) return { ok: false, grund: 'zu_viele_seiten' } as const;

		let dpi: number | null;
		try {
			const groessen = (await aufruf('pdfinfo', ['-f', '1', '-l', String(seiten), 'eingang.pdf'], { timeoutMs: FRIST.pdfinfo, cwd: ordner })).stdout.toString('utf8');
			dpi = aufloesungFuer(seitenGroessen(groessen));
		} catch {
			return { ok: false, grund: 'kaputt' } as const;
		}
		if (dpi === null) return { ok: false, grund: 'seiten_zu_gross' } as const;

		const t = await text(aufruf, ordner);
		try {
			await aufruf('pdftoppm', ['-r', String(dpi), '-png', 'eingang.pdf', 'seite'], { timeoutMs: FRIST.pdftoppm, cwd: ordner });
			// pdftoppm nummeriert mit fuehrenden Nullen nach Seitenzahl (seite-01.png …) — sortiert
			// ergibt das die Reihenfolge der Seiten.
			const dateien = (await readdir(ordner)).filter((n) => /^seite-\d+\.png$/.test(n)).sort();
			if (dateien.length === 0) return { ok: false, grund: 'kaputt' } as const;
			const bilder = await Promise.all(dateien.map((n) => readFile(join(ordner, n))));
			return { ok: true, bild: await stapeln(bilder), ersteSeite: bilder[0], seiten, text: t } as const;
		} catch {
			return { ok: false, grund: 'kaputt' } as const;
		}
	}));
}

/** Nur die Textebene — fuer „Neu lesen“ eines PDF-Bons im Worker. null ohne Text oder bei Fehler. */
export async function pdfTextAus(pdf: Buffer, deps: { aufruf?: PdfAufrufer } = {}): Promise<string | null> {
	const aufruf = deps.aufruf ?? popplerAufruf;
	try {
		return await imOrdner(pdf, (ordner) => text(aufruf, ordner));
	} catch {
		return null;
	}
}
