import { describe, it, expect } from 'vitest';
import { filterAusQuery, statusListe, zaehlerAus, archivStandard, bonAlsFehlgeschlagenMarkieren } from './liste';

const standardPosteingang = { status: 'brauchtDich', monat: null } as const;

describe('filterAusQuery', () => {
	it('nimmt den Standard, wenn nichts gesetzt ist', () => {
		const { filter, hinweise } = filterAusQuery(new URLSearchParams(), standardPosteingang);
		expect(filter).toEqual({ status: 'brauchtDich', monat: null, haendler: null, suche: null });
		expect(hinweise).toEqual([]);
	});

	it('nimmt gesetzte, brauchbare Werte', () => {
		const p = new URLSearchParams('status=bestaetigt&monat=2026-09&haendler=Frischmarkt&suche=milch');
		const { filter } = filterAusQuery(p, standardPosteingang);
		expect(filter).toEqual({ status: 'bestaetigt', monat: '2026-09', haendler: 'Frischmarkt', suche: 'milch' });
	});

	// Der Kern: ein unbrauchbarer Wert wird NICHT still durch den Standard ersetzt, ohne
	// dass es jemand erfaehrt. Der Filter faellt zurueck, aber ein Hinweis nennt es —
	// die Seite zeigt ihn an. Sonst glaubt der Mensch, er saehe den September, und sieht
	// alles.
	it('faellt bei Unbrauchbarem zurueck und sagt es', () => {
		const p = new URLSearchParams('status=egal&monat=2026-13');
		const { filter, hinweise } = filterAusQuery(p, standardPosteingang);
		expect(filter.status).toBe('brauchtDich');
		expect(filter.monat).toBeNull();
		expect(hinweise).toHaveLength(2);
		expect(hinweise[0]).toContain('egal');
		expect(hinweise[1]).toContain('2026-13');
	});

	it('behandelt Leerraum wie nicht gesetzt', () => {
		const p = new URLSearchParams('haendler=   &suche=');
		const { filter } = filterAusQuery(p, standardPosteingang);
		expect(filter.haendler).toBeNull();
		expect(filter.suche).toBeNull();
	});
});

describe('archivStandard', () => {
	// Ein Bon vom August, im September verworfen: mit dem Monatsfilter des Archivs zeigte der
	// Papierkorb ihn nicht, obwohl der Zaehler ihn mitzaehlt (Pruefung 27.09.2026).
	it('zeigt den Papierkorb ohne Monatsfilter', () => {
		expect(archivStandard(new URLSearchParams('status=papierkorb'), '2026-09')).toEqual({ status: 'alle', monat: null });
	});
	it('bleibt sonst beim laufenden Monat', () => {
		expect(archivStandard(new URLSearchParams(''), '2026-09')).toEqual({ status: 'alle', monat: '2026-09' });
		expect(archivStandard(new URLSearchParams('status=bestaetigt'), '2026-09')).toEqual({ status: 'alle', monat: '2026-09' });
	});
});

describe('filterAusQuery — Papierkorb', () => {
	it('kennt den Filter „papierkorb"', () => {
		const { filter, hinweise } = filterAusQuery(new URLSearchParams('status=papierkorb'), { status: 'alle', monat: null });
		expect(filter.status).toBe('papierkorb');
		expect(hinweise).toEqual([]);
	});
});

describe('statusListe', () => {
	// "Braucht dich" ist review UND failed: beides wartet auf einen Menschen. pending und
	// extracting warten auf die Maschine — dieselbe Abgrenzung wie bisher im Posteingang.
	it('uebersetzt die Filter in Bon-Status', () => {
		expect(statusListe('brauchtDich')).toEqual(['review', 'failed']);
		expect(statusListe('wirdGelesen')).toEqual(['pending', 'extracting']);
		expect(statusListe('fehlgeschlagen')).toEqual(['failed']);
		expect(statusListe('bestaetigt')).toEqual(['confirmed']);
		expect(statusListe('papierkorb')).toEqual(['verworfen']);
	});

	// „Alle" hiess bis zum Papierkorb: kein Filter. Jetzt wuerde das den Papierkorb zeigen.
	it('zeigt bei „alle" jeden Status ausser dem Papierkorb', () => {
		const alle = statusListe('alle');
		expect(alle).not.toContain('verworfen');
		expect(alle).toEqual(expect.arrayContaining(['pending', 'extracting', 'review', 'confirmed', 'failed', 'doppelt']));
	});
});

describe('zaehlerAus', () => {
	it('ordnet die Gruppen zu und laesst Fehlendes auf 0', () => {
		const z = zaehlerAus([
			{ status: 'review', n: 7 },
			{ status: 'failed', n: 1 },
			{ status: 'extracting', n: 1 },
			{ status: 'confirmed', n: 42 }
		]);
		expect(z).toEqual({ brauchtDich: 8, wirdGelesen: 1, fehlgeschlagen: 1, bestaetigt: 42, papierkorb: 0, anfragen: 0, eingang: 0, posteingang: 8 });
	});

	it('ist ohne Bons ueberall 0', () => {
		expect(zaehlerAus([])).toEqual({ brauchtDich: 0, wirdGelesen: 0, fehlgeschlagen: 0, bestaetigt: 0, papierkorb: 0, anfragen: 0, eingang: 0, posteingang: 0 });
	});

	it('zaehlt den Papierkorb eigens und nirgends sonst mit', () => {
		const z = zaehlerAus([
			{ status: 'review', n: 2 },
			{ status: 'verworfen', n: 3 }
		]);
		expect(z).toEqual({ brauchtDich: 2, wirdGelesen: 0, fehlgeschlagen: 0, bestaetigt: 0, papierkorb: 3, anfragen: 0, eingang: 0, posteingang: 2 });
	});

	// Abschlusspruefung R2a, I3: „Braucht dich“ ist genau, was der Filter darunter zeigt
	// (review + failed). Verbindungsanfragen und Eingaenge haben im Posteingang eigene Karten und
	// zaehlen nur in der Zahl am Posteingang.
	it('R2a: Verbindungsanfragen zählen am Posteingang, nicht in brauchtDich', () => {
		expect(zaehlerAus([{ status: 'review', n: 2 }], { anfragen: 1 })).toMatchObject({ brauchtDich: 2, anfragen: 1, posteingang: 3 });
	});

	it('R2a: Eingänge (offen + ungesehen) zählen am Posteingang, nicht in brauchtDich', () => {
		const z = zaehlerAus([{ status: 'review', n: 1 }, { status: 'eingang', n: 2 }], { ungesehen: 1 });
		expect(z).toMatchObject({ brauchtDich: 1, eingang: 3, posteingang: 4 });
	});
});

describe('bonAlsFehlgeschlagenMarkieren', () => {
	// 2.11: „Doch ein Bon" setzt beim Rueckfall die Beanstandungen von vorher wieder ein.
	it('setzt die Beanstandungen nur, wenn sie uebergeben werden', async () => {
		const sets: unknown[] = [];
		const d = { update: () => ({ set: (s: unknown) => ({ where: async () => void sets.push(s) }) }) } as never;
		await bonAlsFehlgeschlagenMarkieren(d, 'r1', 'Warteschlange weg');
		await bonAlsFehlgeschlagenMarkieren(d, 'r1', 'Warteschlange weg', ['kein_bon_leer']);
		expect(sets[0]).toEqual({ status: 'failed', failureReason: 'Warteschlange weg' });
		expect(sets[1]).toEqual({ status: 'failed', failureReason: 'Warteschlange weg', needsReviewReason: ['kein_bon_leer'] });
	});
});

describe('Filter „automatisch bestätigt“ (Erkennung optimieren, Regel B)', () => {
	it('filterAusQuery kennt „automatisch“', () => {
		const { filter, hinweise } = filterAusQuery(new URLSearchParams('status=automatisch'), standardPosteingang);
		expect(filter.status).toBe('automatisch');
		expect(hinweise).toEqual([]);
	});

	it("statusListe('automatisch') = ['confirmed']", () => {
		expect(statusListe('automatisch')).toEqual(['confirmed']);
	});
});
