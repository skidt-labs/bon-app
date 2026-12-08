import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 0.14.0 (Entwurf 2026-10-30-warnung-pdf, Review Focus 5): jede Stelle, die die Dateien eines
 * Bons einsammelt — erkennbar an `originalThumbPath` —, muss auch `pdfPath` kennen. Sonst
 * bliebe beim Loeschen (Papierkorb, Mitglied entfernen, sofort loeschen) das PDF liegen, mit
 * dem ganzen Bon darin.
 */
function dateien(ordner: string): string[] {
	return readdirSync(ordner).flatMap((n) => {
		const p = join(ordner, n);
		if (statSync(p).isDirectory()) return dateien(p);
		return /\.(ts|svelte)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
	});
}

describe('Dateien eines Bons', () => {
	it('wer originalThumbPath einsammelt, sammelt auch pdfPath', () => {
		const fehlt = dateien('src')
			.filter((p) => !p.endsWith('db/schema.ts'))
			.filter((p) => {
				const s = readFileSync(p, 'utf8');
				return s.includes('originalThumbPath') && !s.includes('pdfPath');
			});
		expect(fehlt).toEqual([]);
	});
});
