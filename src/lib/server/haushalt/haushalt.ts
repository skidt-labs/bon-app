import { eq } from 'drizzle-orm';
import { db } from '../db';
import { households } from '../db/schema';
import { pgConstraint } from '../db/fehler';
import type { Zugriffskontext } from '../zugriff/kontext';
import { darf, KeineBerechtigung } from '../zugriff/faehigkeiten';
import { haushaltIstLeer, mitgliedschaftBeenden, Schutzregel } from './einladungen';

/**
 * Haushalt einstellen, austreten, loeschen (0.16.0, Entwurf 2026-12-04-haushalte).
 * Umbenennen, Stichwort und Loeschen nur mit der Faehigkeit — sonst KeineBerechtigung.
 */

/** Selbst austreten — erlaubt, ausser die Schutzregeln greifen. Privates geht mit. */
export async function austreten(k: Zugriffskontext): Promise<'ok' | 'letzter-besitzer' | 'letzte-leitung'> {
	try {
		await mitgliedschaftBeenden(k.haushaltId, k.nutzerId, () => {});
		return 'ok';
	} catch (e) {
		if (e instanceof Schutzregel) return e.grund;
		throw e;
	}
}

const NAME_MAX = 60;

export async function haushaltUmbenennen(k: Zugriffskontext, name: string): Promise<'ok' | 'ungueltig'> {
	if (!darf(k, 'haushaltEinstellen')) throw new KeineBerechtigung();
	const sauber = name.trim();
	if (sauber === '' || sauber.length > NAME_MAX) return 'ungueltig';
	await db.update(households).set({ name: sauber }).where(eq(households.id, k.haushaltId));
	return 'ok';
}

/** Dieselbe Form wie der CHECK `households_stichwort_form` in Migration 0037. */
const STICHWORT = /^[a-z0-9-]{2,20}$/;

/**
 * Kleinschreibung, Leerraum weg; leer → null (= kein Stichwort). 'privat' ist reserviert.
 * Auch fuer die Betriebsseite (betrieb/verwaltung.ts) — eine Regel, eine Stelle.
 */
export function stichwortSaeubern(stichwort: string | null | undefined): string | null | 'ungueltig' {
	const sauber = stichwort?.trim().toLowerCase() || null;
	if (sauber !== null && (!STICHWORT.test(sauber) || sauber === 'privat')) return 'ungueltig';
	return sauber;
}

/**
 * Stichwort fuer den Bot setzen (Kleinschreibung, Leerraum weg) oder mit `null`/'' loeschen.
 * 'privat' ist reserviert — es schaltet beim Bot den privaten Upload.
 */
export async function stichwortSetzen(
	k: Zugriffskontext,
	stichwort: string | null
): Promise<'ok' | 'ungueltig' | 'vergeben'> {
	if (!darf(k, 'haushaltEinstellen')) throw new KeineBerechtigung();
	const sauber = stichwortSaeubern(stichwort);
	if (sauber === 'ungueltig') return 'ungueltig';
	try {
		await db.update(households).set({ stichwort: sauber }).where(eq(households.id, k.haushaltId));
		return 'ok';
	} catch (e) {
		if (pgConstraint(e) === 'households_stichwort_unique') return 'vergeben';
		throw e;
	}
}

/**
 * Regel B ein- oder ausschalten (Erkennung optimieren, 0.18.0). Besitzer UND Verwalter —
 * dieselbe Faehigkeit wie das Verwalten des Geteilten, denn es entscheidet, was ohne Menschen
 * ins geteilte Haushaltsbuch kommt.
 */
export async function autoBestaetigenSetzen(k: Zugriffskontext, an: boolean): Promise<void> {
	if (!darf(k, 'geteiltesVerwalten')) throw new KeineBerechtigung();
	await db.update(households).set({ autoBestaetigen: an }).where(eq(households.id, k.haushaltId));
}

/**
 * Haushalt loeschen — in Release 1 nur, wenn er leer ist (keine Bons, Toepfe, Produkte,
 * keine weiteren Mitglieder; dieselbe Pruefung wie beim Einloesen). Offene Einladungen
 * gehen per Kaskade mit, Sitzungen verlieren den Haushalt (ON DELETE SET NULL).
 */
export async function haushaltLoeschenWennLeer(k: Zugriffskontext): Promise<'ok' | 'nicht-leer'> {
	if (!darf(k, 'haushaltLoeschen')) throw new KeineBerechtigung();
	return db.transaction(async (tx) => {
		await tx.select({ id: households.id }).from(households).where(eq(households.id, k.haushaltId)).for('update');
		if (!(await haushaltIstLeer(tx, k.haushaltId, k.nutzerId))) return 'nicht-leer';
		await tx.delete(households).where(eq(households.id, k.haushaltId));
		return 'ok';
	});
}
