import { and, eq, sql } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { products, productAliases } from '$lib/server/db/schema';
import { normalisiereRohtext } from './normalisieren';

/**
 * Aus einer Korrektur eines Menschen eine Regel machen.
 *
 * Das ist der Kern der ganzen Kategorisierung: ohne Lernen bleibt jede Zuordnung ein
 * Modellaufruf — bei jedem Bon, fuer dieselbe Butter. Mit Lernen greift nach ein paar
 * Wochen Stufe 1 fuer den Grossteil des Wagens, die Kosten gehen gegen null, und die
 * Zuordnung wird reproduzierbar statt jedes Mal neu geraten.
 *
 * WIRFT NIE. Ein Fehler beim Lernen darf das Bestaetigen eines Bons nicht scheitern
 * lassen — der Bon ist wichtiger als die gelernte Regel. Deshalb laeuft diese Funktion
 * auch AUSSERHALB der Speicher-Transaktion: ein abgelehntes INSERT wuerde eine
 * umschliessende Transaktion abbrechen, und der gefangene Fehler haette die Korrekturen
 * mitgerissen, statt nur sich selbst.
 */
export async function lerneAusKorrektur(args: {
	householdId: string;
	merchantId: string | null;
	rawText: string;
	categoryId: string;
	/**
	 * Erkennung optimieren (0.18.0): `true` = ein Mensch hat die Kategorie geaendert — das
	 * gilt, auch gegen eine vorhandene Regel (Produkt-Kategorie und Alias werden umgesetzt).
	 * `false` = ein Mensch hat bestaetigt, ohne zu aendern — das ergaenzt nur, was fehlt, und
	 * ueberschreibt nichts.
	 */
	ueberschreiben: boolean;
}): Promise<void> {
	try {
		const name = args.rawText.trim();
		const schluessel = normalisiereRohtext(args.rawText);
		// Ohne Schluessel gibt es nichts wiederzuerkennen. Eine Alias-Zeile mit leerem
		// Text traefe spaeter auf jeden namenlosen Posten.
		if (name === '' || schluessel === '') return;

		// products hat KEINE Eindeutigkeitsregel auf dem Namen (nur den Primaerschluessel),
		// also erst nachsehen. Ein blindes Einfuegen legte bei jeder Korrektur desselben
		// Artikels ein weiteres Produkt an — Karteileichen, an denen spaeter Kategorien
		// haengen, die niemand mehr findet.
		const [vorhanden] = await db
			.select({ id: products.id, kategorie: products.defaultCategoryId })
			.from(products)
			.where(and(eq(products.householdId, args.householdId), eq(products.canonicalName, name)))
			.limit(1);

		// Bestaetigt ohne Aenderung, aber das Produkt gleichen Namens traegt eine ANDERE Kategorie
		// (anderer Haendler, frueher von Hand gesetzt): ein Alias darauf widerspraeche der
		// Bestaetigung. Dann lieber nichts lernen — entscheiden muss eine Hand-Aenderung.
		if (vorhanden && !args.ueberschreiben && vorhanden.kategorie !== args.categoryId) return;
		let produktId = vorhanden?.id ?? null;
		// Ohne diese Zeile blieb eine Hand-Aenderung wirkungslos, sobald das Produkt schon
		// existierte: der Alias zeigte weiter aufs Produkt, und dessen alte Kategorie galt.
		if (produktId !== null && args.ueberschreiben) {
			await db.update(products).set({ defaultCategoryId: args.categoryId }).where(eq(products.id, produktId));
		}
		if (produktId === null) {
			const [neu] = await db
				.insert(products)
				.values({
					householdId: args.householdId,
					canonicalName: name,
					defaultCategoryId: args.categoryId
				})
				.returning({ id: products.id });
			produktId = neu?.id ?? null;
		}
		// Ein Alias ohne Produkt waere eine kaputte Zeile im Gedaechtnis: er wuerde spaeter
		// gefunden und zeigte auf nichts.
		if (produktId === null) return;

		const alias = db.insert(productAliases).values({
			householdId: args.householdId,
			productId: produktId,
			merchantId: args.merchantId,
			rawTextNormalized: schluessel,
			createdFrom: 'manual'
		});
		if (!args.ueberschreiben) {
			// Bestaetigt ohne Aenderung: eine vorhandene Regel bleibt, wie sie ist (auch ihre hits).
			await alias.onConflictDoNothing({
				target: [productAliases.householdId, productAliases.merchantId, productAliases.rawTextNormalized]
			});
			return;
		}
		await alias
			// Derselbe Text beim selben Haendler IM SELBEN HAUSHALT ist dieselbe Regel, keine
			// zweite: sie wird ueberschrieben, und `hits` zaehlt mit, wie oft sie sich bewaehrt
			// hat. Seit 0.16.0 mit dem Haushalt im Ziel — vorher haengte ein zweiter Haushalt
			// die Regel des ersten still auf sein eigenes Produkt um.
			.onConflictDoUpdate({
				target: [productAliases.householdId, productAliases.merchantId, productAliases.rawTextNormalized],
				set: { productId: produktId, hits: sql`${productAliases.hits} + 1` }
			});
	} catch (fehler) {
		// Nur die Meldung, nie das rohe Fehlerobjekt: ein Postgres-Fehler kann
		// Verbindungsdaten mitschleppen, und in dieses Projekt darf kein Geheimnis in ein
		// Log geraten (dieselbe Regel wie bei haendlerAufloesen im Worker).
		const meldung = fehler instanceof Error ? fehler.message : String(fehler);
		console.error(`[kategorien] Lernen fehlgeschlagen, der Bon bleibt unberuehrt: ${meldung}`);
	}
}
