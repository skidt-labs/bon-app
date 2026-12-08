import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { testHaushalt, zurueckgerollt } from '$lib/server/db/testdaten';
import { pgCode, pgConstraint } from '$lib/server/db/fehler';
import { bonAnlegen } from './liste';

/**
 * Upload-Schluessel (0.14.0, Migration 0036) gegen die Test-Datenbank, zurueckgerollt:
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/bons/upload-schluessel.db.test.ts
 */
const AUS = process.env.RUN_DB_TESTS !== '1';

describe.skipIf(AUS)('Upload-Schluessel', () => {
	it('derselbe Schluessel desselben Nutzers: der zweite Bon scheitert am benannten Index', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			const schluessel = randomUUID();
			const felder = { imagePath: 'test/u.webp', thumbPath: 'test/u.thumb.webp', source: 'camera' as const, clientUploadId: schluessel };
			await bonAnlegen(tx as never, k, felder);
			const fehler = await tx.transaction((innen) => bonAnlegen(innen as never, k, felder)).catch((e) => e);
			expect(pgCode(fehler)).toBe('23505');
			expect(pgConstraint(fehler)).toBe('receipts_client_upload_unique');
		});
	});

	it('ohne Schluessel beliebig oft', async () => {
		await zurueckgerollt(async (tx) => {
			const { k } = await testHaushalt(tx);
			const felder = { imagePath: 'test/u.webp', thumbPath: 'test/u.thumb.webp', source: 'camera' as const };
			await bonAnlegen(tx as never, k, felder);
			await bonAnlegen(tx as never, k, felder);
		});
	});
});
