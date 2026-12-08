import { error, redirect } from '@sveltejs/kit';
import { asc, desc, eq, not, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '$lib/server/db';
import { extractionRuns, categories } from '$lib/server/db/schema';
import { bonLaden, bonPositionenLaden } from '$lib/server/bons/liste';
import { stapelLaden } from '$lib/server/receipts/stapel';
import { originalKurz } from '$lib/server/bons/doppelt';
import { darfBonVerwerfen } from '$lib/server/zugriff/kontext';
import { vonReserveGelesen } from '$lib/bons/anzeige';
import { wortschatzLaden } from '$lib/server/bons/wortschatz';
import { zielBonGebunden, zielBonGesehen } from '$lib/server/zuordnung/eingang';
import { herkunftLaden, zuordnungenJeId } from '$lib/server/zuordnung/eingangsliste';
import { verbundeneHaushalte } from '$lib/server/zuordnung/verbindungen';
import { darf } from '$lib/server/zugriff/faehigkeiten';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!locals.user) redirect(302, '/auth/login');
	const k = locals.zugriff!;
	const receipt = await bonLaden(db, k, params.id);
	if (!receipt) error(404, 'Bon nicht gefunden');

	// ORDER BY line_no ist die einzig mögliche Sortierung (keine separate
	// Positionsspalte) und für alle Zeilen bis auf höchstens eine auch die RICHTIGE —
	// nur eine wegen einer doppelten Original-Nummer umnummerierte Zeile (Task 11)
	// liegt danach an der falschen Stelle.
	//
	// Bis zum 17.09.2026 markierte die alte Prüfansicht diese eine Zeile eigens
	// (findRenumberedItemId). Seit Etappe 2 gibt es die bessere Auskunft: `ocr_zeile`
	// sagt je Position, WO sie im Bild steht — und wo das nicht eindeutig war, steht
	// dort null und die Ansicht zeichnet keinen Rahmen. Das ist dieselbe Warnung,
	// nur wahrer. Der Grund selbst bleibt als `duplicate_line_no` in
	// `needs_review_reason` und steht im Hinweisstreifen über den Positionen.
	const items = await bonPositionenLaden(db, receipt.id);
	// R2a: ein Ziel-Bon ist angesehen (der Hinweis „neu von …“ faellt weg) — kein Anfassen.
	// Gebunden (haengt noch am Absender): kein Verwerfen, sondern Ablehnen.
	const gebunden = receipt.zuordnungId ? (await zielBonGesehen(k, receipt.id), await zielBonGebunden(db, receipt.zuordnungId)) : false;
	const herkunft = await herkunftLaden(db, receipt.zuordnungId);
	// R2a Absender: „für“-Auswahl nur mit Verbindung, mit `zuordnen` und nie an einem Ziel-Bon
	// (keine Ketten). Je Zeile die Zuordnung, an der sie haengt (Hinweise, Sperren, Zuruecknehmen).
	const darfZuordnen = darf(k, 'zuordnen') && !receipt.zuordnungId;
	const [verbunden, zuordnungJe] = await Promise.all([
		darfZuordnen ? verbundeneHaushalte(k.haushaltId) : Promise.resolve([]),
		zuordnungenJeId(db, k, items.flatMap((i) => (i.zuordnungId ? [i.zuordnungId] : [])))
	]);

	// Die OCR-Zeilen des JUENGSTEN Laufs — der ist der, aus dem die Positionen stammen
	// (saveResult loescht die alten Positionen und schreibt neue). null, wenn der Lauf
	// keine Boxen hatte: dann zeigt die Pruefansicht keinen Rahmen und sagt das
	// (Etappe 3), statt zu raten.
	const [lauf] = await db
		.select({ ocrZeilen: extractionRuns.ocrZeilen, kiRolle: extractionRuns.kiRolle, error: extractionRuns.error })
		.from(extractionRuns)
		.where(eq(extractionRuns.receiptId, receipt.id))
		.orderBy(desc(extractionRuns.createdAt))
		.limit(1);
	const ober = alias(categories, 'ober');
	// Raten nur, wo noch geprueft wird (Entwurf 2026-11-06-pruefhilfen, §2b): bestaetigte Bons
	// sind geprueft, die anderen gesperrt.
	const raten = receipt.status === 'review' || receipt.status === 'failed';
	const [kategorien, stapel, original, wortschatz] = await Promise.all([
		db
			.select({ id: categories.id, name: categories.name, oberName: ober.name })
			.from(categories)
			.leftJoin(ober, eq(categories.parentId, ober.id))
			// Waehlbar sind nur Blaetter: alle Unterkategorien und die Oberkategorien ohne
			// Kinder. Eine Oberkategorie MIT Kindern waere zu grob und stuende doppelt in
			// der Liste — einmal als "Lebensmittel" und einmal als "Lebensmittel › Brot".
			// Von 51 Kategorien fallen so 8 heraus.
			.where(
				not(
					sql`exists (select 1 from ${categories} as kind where kind.parent_id = ${categories.id})`
				)
			)
			// Blattkategorien ohne Elternteil zuerst (oberName ist null), danach je
			// Oberkategorie alphabetisch — dieselbe Ordnung, die die Anzeige zeigt.
			.orderBy(asc(ober.name), asc(categories.name)),
		stapelLaden(db, k, receipt.id),
		// Nur fuer den Doppel-Hinweis. null auch dann, wenn es ein Original gibt, das dieser
		// Mensch nicht (mehr) sehen darf — dann sagt das Band nur, dass es eines gab.
		receipt.vermutetesOriginalId ? originalKurz(db, k, receipt.vermutetesOriginalId) : null,
		raten ? wortschatzLaden(db, k) : { woerter: [] as [string, number][], getippt: [] as string[] }
	]);

	return {
		receipt,
		items: items.map((i) => ({ ...i, fuer: i.fuerHouseholdId, zuordnung: i.zuordnungId ? (zuordnungJe.get(i.zuordnungId) ?? null) : null })),
		verbunden: verbunden.map((v) => ({ id: v.householdId, name: v.name })),
		darfZuordnen,
		// Wartet der Bon aufs Lesen, gehoeren die Zeilen des letzten Laufs womoeglich zu einem
		// Bild, das es so nicht mehr gibt (Bild bearbeiten, bons/bild.ts) — dann keine Rahmen.
		ocrZeilen: receipt.status === 'pending' || receipt.status === 'extracting' ? null : (lauf?.ocrZeilen ?? null),
		kategorien,
		stapel,
		original,
		// Woerter der bestaetigten Bons mit Haeufigkeit — die Ansicht raet daraus (woerter.ts).
		wortschatz: wortschatz.woerter,
		// Davon die, die ein Mensch getippt hat: nur dorthin wird gleich eingesetzt (I5).
		wortschatzGetippt: wortschatz.getippt,
		// Cloud-Reserve: der Vermerk, wenn der juengste Lauf von der Reserve kam (Entwurf 2026-10-01).
		vonReserve: vonReserveGelesen(receipt.status, lauf),
		// Verwerfen darf, wer ihn hochgeladen hat, und der Verwalter (bons/papierkorb.ts). Einen
		// gebundenen Ziel-Bon verwirft niemand — dort steht „Ablehnen“ (Rueckfrage in der Ansicht).
		darfVerwerfen: darfBonVerwerfen(k, receipt.uploadedBy) && !gebunden,
		// 0.16.0: ueber privat entscheidet nur, wer den Bon hochgeladen hat (korrekturen.ts). Ein
		// Ziel-Bon ist nie privat (R2a) — sein Hochlader ist die absendende Person.
		istHochlader: receipt.uploadedBy === k.nutzerId && !receipt.zuordnungId,
		// R2a: Ziel-Bon — Herkunft, offen (wartet auf Annahme), gebunden (Ablehnen moeglich).
		ziel:
			receipt.zuordnungId && herkunft
				? {
						zuordnungId: receipt.zuordnungId,
						haushalt: herkunft.haushalt,
						person: herkunft.person,
						offen: receipt.status === 'eingang',
						gebunden,
						darfEntscheiden: darf(k, 'eingangEntscheiden')
					}
				: null
	};
};
