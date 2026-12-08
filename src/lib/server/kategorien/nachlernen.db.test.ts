/**
 * Einmal nachlernen aus dem, was Menschen schon bestaetigt haben (Erkennung optimieren,
 * Task 7). `lerneAusKorrektur` schreibt ueber die globale Verbindung — deshalb eigener
 * Haushalt mit Test-Slug und Aufraeumen im `finally`.
 *
 *   DATABASE_URL="postgres://bon:$(cat secrets/db-password)@127.0.0.1:55432/bon_test" RUN_DB_TESTS=1 \
 *     npx vitest run src/lib/server/kategorien/nachlernen.db.test.ts
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { households, users, merchants, categories, receipts, receiptItems, products } from '$lib/server/db/schema';
import { lerneAusKorrektur } from './lernen';
import { ausBestaetigtenLernen } from './nachlernen';

const AN = process.env.RUN_DB_TESTS === '1';

type BonArt = { status: 'confirmed' | 'review'; sichtbarkeit: 'geteilt' | 'privat'; auto: boolean };

async function mitHaushalt(f: (h: { id: string; haendler: string; x: string; y: string; bon: (a: BonArt, zeilen: { text: string; art?: 'article' | 'deposit' | 'discount' | 'info'; kat: string | null }[]) => Promise<void> }) => Promise<void>) {
	const [h] = await db.insert(households).values({ name: 'Haushalt Musterstadt', slug: `test-${randomUUID()}` }).returning({ id: households.id });
	const [u] = await db.insert(users).values({ oidcSub: `test-${randomUUID()}`, email: `${randomUUID()}@example.invalid`, displayName: 'Erika' }).returning({ id: users.id });
	const [m] = await db.insert(merchants).values({ name: 'Musterladen', normalizedName: `test-${randomUUID()}` }).returning({ id: merchants.id });
	const [x, y] = await db.select({ id: categories.id }).from(categories).limit(2);
	const bon = async (a: BonArt, zeilen: { text: string; art?: 'article' | 'deposit' | 'discount' | 'info'; kat: string | null }[]) => {
		const [b] = await db
			.insert(receipts)
			.values({
				householdId: h.id,
				uploadedBy: u.id,
				imagePath: 'test/nachlernen.webp',
				thumbPath: 'test/nachlernen.thumb.webp',
				merchantId: m.id,
				status: a.status,
				sichtbarkeit: a.sichtbarkeit,
				autoBestaetigt: a.auto,
				...(a.status === 'confirmed' ? { confirmedAt: new Date() } : {})
			})
			.returning({ id: receipts.id });
		await db.insert(receiptItems).values(
			zeilen.map((z, i) => ({ receiptId: b.id, lineNo: i + 1, rawText: z.text, lineType: z.art ?? 'article', totalPriceCents: 100, categoryId: z.kat }))
		);
	};
	try {
		await f({ id: h.id, haendler: m.id, x: x.id, y: y.id, bon });
	} finally {
		await db.delete(receipts).where(eq(receipts.householdId, h.id));
		await db.delete(households).where(eq(households.id, h.id));
		await db.delete(users).where(eq(users.id, u.id));
		await db.delete(merchants).where(eq(merchants.id, m.id));
	}
}

const produkte = async (h: string) =>
	(await db.select({ name: products.canonicalName, k: products.defaultCategoryId }).from(products).where(eq(products.householdId, h))).sort((a, b) =>
		a.name.localeCompare(b.name)
	);

describe.skipIf(!AN)('ausBestaetigtenLernen', () => {
	it('zählt Bons und Zeilen; Pfand, Rabatt, Info und Zeilen ohne Kategorie werden nicht gelernt', () =>
		mitHaushalt(async (h) => {
			await h.bon({ status: 'confirmed', sichtbarkeit: 'geteilt', auto: false }, [
				{ text: 'BUTTER', kat: h.x },
				{ text: 'MILCH', kat: h.y },
				{ text: 'PFAND', art: 'deposit', kat: h.x },
				{ text: 'RABATT', art: 'discount', kat: h.x },
				{ text: 'HINWEIS', art: 'info', kat: h.x },
				{ text: 'KAESE', kat: null }
			]);
			expect(await ausBestaetigtenLernen(h.id)).toEqual({ bons: 1, zeilen: 2 });
			expect(await produkte(h.id)).toEqual([
				{ name: 'BUTTER', k: h.x },
				{ name: 'MILCH', k: h.y }
			]);
		}));

	it('automatisch bestätigter Bon lehrt nichts', () =>
		mitHaushalt(async (h) => {
			await h.bon({ status: 'confirmed', sichtbarkeit: 'geteilt', auto: true }, [{ text: 'BUTTER', kat: h.x }]);
			expect(await ausBestaetigtenLernen(h.id)).toEqual({ bons: 0, zeilen: 0 });
			expect(await produkte(h.id)).toEqual([]);
		}));

	it('privater Bon lehrt nichts, ungeprüfter auch nicht', () =>
		mitHaushalt(async (h) => {
			await h.bon({ status: 'confirmed', sichtbarkeit: 'privat', auto: false }, [{ text: 'RING', kat: h.x }]);
			await h.bon({ status: 'review', sichtbarkeit: 'geteilt', auto: false }, [{ text: 'BROT', kat: h.x }]);
			expect(await ausBestaetigtenLernen(h.id)).toEqual({ bons: 0, zeilen: 0 });
			expect(await produkte(h.id)).toEqual([]);
		}));

	it('überschreibt keine vorhandene Regel', () =>
		mitHaushalt(async (h) => {
			await lerneAusKorrektur({ householdId: h.id, merchantId: h.haendler, rawText: 'BUTTER', categoryId: h.y, ueberschreiben: true });
			await h.bon({ status: 'confirmed', sichtbarkeit: 'geteilt', auto: false }, [{ text: 'BUTTER', kat: h.x }]);
			await ausBestaetigtenLernen(h.id);
			expect(await produkte(h.id)).toEqual([{ name: 'BUTTER', k: h.y }]);
		}));
});
