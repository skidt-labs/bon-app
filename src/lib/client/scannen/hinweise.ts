/**
 * Warnungen nach dem Hochladen auf der Scan-Seite (Entwurf 2026-10-30-warnung-pdf, „Scan-Bildschirm“):
 * ein einzelnes Foto bekommt sofort eine Karte; bei einer Mehrfachauswahl wird gesammelt und am
 * Ende EINE Liste gezeigt — keine Karte je Bild mitten im Durchgang.
 */
import type { Grund } from '$lib/bons/hinweise';

export type BonHinweis = { id: string; gruende: Grund[] };

export function istPdfDatei(f: { type: string; name: string }): boolean {
	return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
}

export function hinweiseVerteilen(
	neu: BonHinweis[] | undefined,
	lage: { auswahl: number; sammel: BonHinweis[] }
): { karte: BonHinweis | null; sammel: BonHinweis[] } {
	if (!neu?.length) return { karte: null, sammel: lage.sammel };
	// Das juengste zuletzt: ging ein aelteres Offline-Foto im selben Durchgang mit, steht es davor.
	if (lage.auswahl <= 1) return { karte: neu[neu.length - 1], sammel: lage.sammel };
	return { karte: null, sammel: [...lage.sammel, ...neu] };
}

/** „Neu fotografieren“ / „Verwerfen“: der gerade hochgeladene Bon geht sofort weg. null = ok, sonst der Satz. */
export async function sofortLoeschenAnfrage(id: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
	try {
		const res = await fetchImpl(`/api/receipts/${id}/sofort-loeschen`, { method: 'POST' });
		if (res.ok) return null;
		const j = (await res.json().catch(() => null)) as { message?: string } | null;
		return j?.message ?? `Löschen fehlgeschlagen (HTTP ${res.status}).`;
	} catch {
		return 'Keine Verbindung — der Bon bleibt, du kannst ihn im Posteingang verwerfen.';
	}
}
