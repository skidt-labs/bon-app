import { formatCents } from '$lib/money';
import { MITWANDERND, mitwandernd } from '$lib/bons/zeilenarten';

/**
 * R2a Pruefansicht des Absenders (Entwurf 2026-12-07-haushalte-r2a, „Zuordnen“): Vormerken,
 * Aufteilung, Hinweise. Rein — rechnet wie der Server (zuordnung/senden.ts, zaehlen.ts):
 * abgeschickt zaehlt woanders, solange die Zuordnung offen oder angenommen ist; vorgemerkte
 * Artikelzeilen nehmen ihre mitwandernden Zeilen (Rabatt, Pfand, Treue) mit, `info` nie.
 */
export { mitwandernd };

export type ZeilenZuordnung = {
	zuordnungId: string;
	zielId: string;
	haushalt: string;
	status: 'offen' | 'angenommen' | 'abgelehnt' | 'zurueckgenommen';
	/** Im Ziel angenommen oder eine Kategorie geaendert — dann kein Zuruecknehmen mehr. */
	angefasst: boolean;
};

export type ZuordnungsZeile = {
	lineNo: number;
	lineType: string;
	appliesToLine: number | null;
	totalPriceCents: number;
	/** Vorgemerkt fuer diesen Haushalt (id); null = bei uns. */
	fuer?: string | null;
	/** Die Zuordnung, an der die Zeile haengt (auch abgelehnte/zurueckgenommene), sonst null. */
	zuordnung?: ZeilenZuordnung | null;
	/** Nur in der Ansicht: zum gemeinsamen Zuordnen markiert. */
	markiert?: boolean;
};

const LAUFEND = ['offen', 'angenommen'];
export const abgeschickt = (z: Pick<ZuordnungsZeile, 'zuordnung'>): boolean => !!z.zuordnung && LAUFEND.includes(z.zuordnung.status);

/** Wohin die Zeile geht: { id, name } oder null (bleibt bei uns). */
function wohin(z: ZuordnungsZeile, zeilen: readonly ZuordnungsZeile[], namen: Map<string, string>): { id: string; name: string; mit?: number } | null {
	if (abgeschickt(z)) return { id: z.zuordnung!.zielId, name: z.zuordnung!.haushalt };
	if (z.lineType === 'article') return z.fuer ? { id: z.fuer, name: namen.get(z.fuer) ?? 'anderer Haushalt' } : null;
	if (z.appliesToLine === null || !(MITWANDERND as readonly string[]).includes(z.lineType)) return null;
	const artikel = zeilen.find((a) => a.lineNo === z.appliesToLine);
	// Eine Zeile, die nach dem Abschicken dazukam, bleibt bei uns (der Server nimmt sie nicht mit).
	if (!artikel || artikel.lineType !== 'article' || abgeschickt(artikel) || !artikel.fuer) return null;
	return { id: artikel.fuer, name: namen.get(artikel.fuer) ?? 'anderer Haushalt', mit: artikel.lineNo };
}

export function aufteilung(
	zeilen: readonly ZuordnungsZeile[],
	namen: Map<string, string>
): { beiUns: number; an: { haushalt: string; cents: number }[] } {
	let beiUns = 0;
	const an = new Map<string, number>();
	for (const z of zeilen) {
		const w = wohin(z, zeilen, namen);
		if (w === null) beiUns += z.totalPriceCents;
		else an.set(w.name, (an.get(w.name) ?? 0) + z.totalPriceCents);
	}
	return { beiUns, an: [...an].map(([haushalt, cents]) => ({ haushalt, cents })) };
}

/** `Bei uns zählen: 21,85 € · an Zentrale: 0,99 €` — leer, solange nichts woanders hingeht. */
export function aufteilungsText(a: { beiUns: number; an: { haushalt: string; cents: number }[] }): string {
	if (a.an.length === 0) return '';
	return [`Bei uns zählen: ${formatCents(a.beiUns)} €`, ...a.an.map((x) => `an ${x.haushalt}: ${formatCents(x.cents)} €`)].join(' · ');
}

/** Die markierten Artikelzeilen fuer `ziel` vormerken (null = bei uns); Markierungen fallen weg. */
export function markierteZuordnen<T extends ZuordnungsZeile>(zeilen: readonly T[], ziel: string | null): T[] {
	return zeilen.map((z) => ({
		...z,
		fuer: z.markiert && z.lineType === 'article' && !abgeschickt(z) ? ziel : (z.fuer ?? null),
		markiert: false
	}));
}

/** Der Hinweis unter einer Zeile: abgeschickt, abgelehnt, wandert mit — sonst null. */
export function zeilenHinweis(z: ZuordnungsZeile, zeilen: readonly ZuordnungsZeile[], namen: Map<string, string>): string | null {
	if (abgeschickt(z)) return `an ${z.zuordnung!.haushalt} abgeschickt`;
	const w = wohin(z, zeilen, namen);
	if (w?.mit !== undefined) return `geht mit Zeile ${w.mit} an ${w.name}`;
	if (w === null && z.zuordnung?.status === 'abgelehnt') return `von ${z.zuordnung.haushalt} abgelehnt`;
	return null;
}

type SpeicherAntwort = {
	zuordnung?: { abgeschickt: { haushalt: string; positionen: number }[]; weggefallen: string[] };
	vormerkungenWeg?: number;
} | null;

/** Was nach dem Speichern/Bestaetigen zu sagen ist — nie still (Entwurf: „die Prüfansicht sagt das“). */
export function speicherHinweis(antwort: SpeicherAntwort): string {
	if (!antwort) return '';
	const saetze = [
		...(antwort.zuordnung?.abgeschickt ?? []).map((a) => `${a.positionen} ${a.positionen === 1 ? 'Position' : 'Positionen'} an ${a.haushalt} abgeschickt.`),
		...(antwort.zuordnung?.weggefallen ?? []).map((h) => `${h} ist nicht mehr verbunden — die Vormerkung ist weggefallen.`)
	];
	const weg = antwort.vormerkungenWeg ?? 0;
	if (weg > 0) saetze.push(weg === 1 ? '1 Vormerkung ist beim Neuschreiben weggefallen.' : `${weg} Vormerkungen sind beim Neuschreiben weggefallen.`);
	return saetze.join(' ');
}

/** Bonliste des Absenders: `davon 0,99 € an Zentrale` (Entwurf „Zählen beim Absender“). */
export function abgegebenText(abgegeben: readonly { haushalt: string; cents: number }[]): string {
	if (abgegeben.length === 0) return '';
	return 'davon ' + abgegeben.map((a) => `${formatCents(a.cents)} € an ${a.haushalt}`).join(', ');
}

/**
 * Die Zeilen fuer den Korrektur-Rumpf: ausdruecklich die Felder des Vertrags (korrekturenSchema),
 * nicht „alles ausser …“ — die geladenen Zeilen tragen receiptId, productId, confidence und die
 * Ansichtsfelder (ocrZeile, geratenAus, markiert, zuordnung) mit. R2a: `fuer` MUSS mit, sonst
 * hiesse es fuer den Server „keine Vormerkung“, und sie fiele beim Speichern still weg.
 */
export function rumpfZeilen(
	zeilen: readonly {
		id: string | null;
		lineNo: number;
		rawText: string;
		lineType: string;
		quantity: string | null;
		unit: string | null;
		unitPriceCents: number | null;
		totalPriceCents: number;
		vatClass: string | null;
		appliesToLine: number | null;
		categoryId: string | null;
		fuer?: string | null;
	}[]
) {
	return zeilen.map((z) => ({
		id: z.id,
		lineNo: z.lineNo,
		rawText: z.rawText,
		lineType: z.lineType,
		quantity: z.quantity,
		unit: z.unit,
		unitPriceCents: z.unitPriceCents,
		totalPriceCents: z.totalPriceCents,
		vatClass: z.vatClass,
		appliesToLine: z.appliesToLine,
		categoryId: z.categoryId,
		fuer: z.fuer ?? null
	}));
}
