/**
 * R2a: Annehmen/Ablehnen eines Eingangs (Posteingang-Karte, Ziel-Bon-Ansicht) und Zuruecknehmen
 * durch den Absender (Pruefansicht) — wie papierkorbAktion testbar ohne Browser. Die Rueckfrage
 * vor dem Ablehnen stellt die Oberflaeche.
 */
export type Entscheidung = 'annehmen' | 'ablehnen' | 'zuruecknehmen';

export async function eingangEntscheiden(
	zuordnungId: string,
	entscheidung: Entscheidung,
	fetchImpl: typeof fetch = fetch
): Promise<{ ok: true } | { ok: false; meldung: string }> {
	let antwort: Response;
	try {
		antwort = await fetchImpl(`/api/zuordnungen/${zuordnungId}/${entscheidung}`, { method: 'POST' });
	} catch {
		return { ok: false, meldung: 'Keine Verbindung — bitte später noch einmal versuchen.' };
	}
	if (antwort.ok) return { ok: true };
	if (antwort.status === 404) {
		return {
			ok: false,
			meldung:
				entscheidung === 'zuruecknehmen'
					? 'Diese Zuordnung gibt es nicht mehr — vielleicht hat der andere Haushalt schon abgelehnt.'
					: 'Diesen Eingang gibt es nicht mehr — vielleicht hat der andere Haushalt ihn zurückgenommen.'
		};
	}
	const j = (await antwort.json().catch(() => null)) as { message?: unknown } | null;
	const meldung = typeof j?.message === 'string' && j.message.trim() !== '' ? j.message : `Das hat nicht geklappt (HTTP ${antwort.status}).`;
	return { ok: false, meldung };
}
