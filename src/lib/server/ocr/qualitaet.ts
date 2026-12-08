import { BETRAG_REGEX, DATUM_REGEX, betraegeInCent } from '$lib/bons/betraege';

// Umgezogen nach $lib/bons/betraege (2026-09-17, Oberflaeche 3.4): die Pruefansicht
// braucht dieselbe Rechnung im Browser, und $lib/server ist dort verboten.
export { betraegeInCent };

/**
 * Prüft, ob ein von Tesseract gelieferter Text überhaupt als Kassenbon taugt.
 *
 * Der Anlass (Entwurf E3, 2026-09-15): an einem 297px breiten Foto lieferte Tesseract
 *
 *   L$DL / A, / AAl / 3 A / min ö eten 9 äreen / E / | Aa
 *
 * — kein Fehler, sondern Kauderwelsch. Gibt man DAS einem Sprachmodell, erfindet es
 * einen Bon, statt zu sagen "das kann ich nicht lesen". Diese Funktion steht deshalb
 * VOR dem Modell: fällt sie durch, wird der Bon markiert statt geraten (Entscheidung
 * des Betreibers: im Zweifel markieren — lieber einer zu viel zur Handprüfung als
 * einer, bei dem geraten wurde).
 *
 * ## Die drei Signale
 *
 * Ein Kassenbon ist im Kern eine Liste von Geldbeträgen mit einer Summe und einem
 * Datum. Drei Signale, jedes für sich schon aussagekräftig, aber keins allein
 * verlässlich (siehe unten, warum nicht):
 *
 *  1. `anzahlBetraege` — Zeilen im deutschen Geldformat (`1,29` oder `1.29`, auch mit
 *     OCR-Leerraum um das Trennzeichen: `84 ,00`). Das ist der eigentliche INHALT
 *     eines Bons; ohne mindestens ein paar davon gibt es nichts zu strukturieren,
 *     unabhängig davon, wie sauber der Rest aussieht.
 *  2. `hatSummenzeile` — ein Schlüsselwort der Endsumme (`zu zahlen`, `Summe`,
 *     `Gesamtbetrag`, `Endbetrag`). Steht meist groß/fett gedruckt und übersteht OCR
 *     dadurch oft besser als die kleinteiligen Artikelzeilen.
 *  3. `hatDatum` — ein Kaufdatum, deutsch (`25.08.2026`, auch mit OCR-Rutscher auf
 *     Komma: `25,08,26`) oder ISO (`2026-08-05`).
 *
 * ## Die Verknüpfung — und warum NICHT anders
 *
 * `brauchbar = anzahlBetraege >= MIN_BETRAEGE && (hatSummenzeile || hatDatum)`
 *
 * Beträge sind PFLICHT: ein Text mit Summenzeile und Datum, aber ohne erkennbare
 * Beträge, wäre für die Struktur-Extraktion trotzdem wertlos — es gäbe keine
 * Positionen zum Zuordnen. Zusätzlich muss mindestens EINES der beiden anderen
 * Signale da sein: das verhindert, dass ein Text durchrutscht, der zufällig zwei
 * Kommazahlen enthält, sonst aber gar nicht wie ein Bon aussieht (ein Bon ohne jeden
 * Hinweis auf Summe UND Datum ist kein Bon).
 *
 * Warum nicht "alle drei Pflicht"? Weil dann ein Bon durchfiele, bei dem GENAU eine
 * Zeile (die Summenzeile ODER die Datumszeile) verunglückt ist, obwohl die Artikel
 * klar lesbar sind — und genau das soll die Prüfung NICHT tun (siehe Aufgabenstellung:
 * "was passiert, wenn genau das eine fehlt oder verstümmelt ist"). Ein Bon mit vielen
 * lesbaren Beträgen und einem von zwei Kontextsignalen ist immer noch brauchbar; nur
 * wenn ZWEI der drei Signale gleichzeitig fehlen, ist die Lage zweifelhaft genug, um
 * zu markieren.
 *
 * ## Ein Signal, das GEMESSEN und wieder verworfen wurde
 *
 * Naheliegend wäre ein Anteil "wortartiger" Tokens (nur Buchstaben, Länge ≥ 3) als
 * viertes Signal — Kauderwelsch besteht ja aus Fragmenten wie "AAl" oder "min ö eten".
 * An den fünf echten Testvorlagen (siehe `tests/fixtures/ocr/`) nachgemessen, trennt
 * das aber NICHT: der Kauderwelsch-Text kam auf einen wortartigen Anteil von 0.43,
 * der klar lesbare Jack-Wolfskin-Bon nur auf 0.28 — SCHLECHTER als das Kauderwelsch.
 * Grund: der untere Beleg-Rand jedes Lidl-Bons ("Eingelöste Coupons", "Erhaltene
 * Punkte", "Einkauf getätigt in") ist immer lesbarer Fließtext, auch wenn genau die
 * Artikel- und Summenzeilen darüber komplett unlesbar sind — dieses Signal hätte also
 * regelmäßig genau den Fall verfehlt, den es fangen soll. Deshalb hier nicht
 * verwendet. Diese Notiz bleibt stehen, damit niemand das Signal ungeprüft wieder
 * einbaut.
 *
 * Diese Funktion selbst wirft nie — ein Text, der an keiner Regel andockt, ergibt
 * einfach `brauchbar: false`, nie eine Ausnahme.
 */

/** Schlüsselwörter der Endsumme. Wortgrenzen sorgen dafür, dass z. B. "Summe" nicht
 * zufällig in einem Artikelnamen mitgezählt wird.
 *
 * Auch links angeschnitten: Im Echtbetrieb (27.09.2026) fielen gut lesbare Fotos durch,
 * weil der erste Buchstabe am Bildrand fehlte — aus „SUMME" wurde „UMME", aus „zu zahlen"
 * „u zahlen". Beide Reste sind als eigenes Wort so selten, dass sie sicher genug sind. */
const SUMMENZEILE_REGEX = /(\bz?u\s*zahlen|\bs?umme\b|gesamtbetrag|gesamt\s*betrag|endbetrag)/i;

/** Ab wie vielen erkannten Beträgen ein Bon als "hat Beträge" zählt. An den vier
 * lesbaren Testvorlagen lag der Wert real zwischen 16 und 47 (siehe Aufgaben-Bericht);
 * die Grenze liegt bewusst weit darunter, damit auch ein stark beschnittener oder
 * teilweise unlesbarer Bon noch durchkommt — sie muss nur Kauderwelsch (0 Treffer in
 * der Vorlage) von echtem Bontext trennen, nicht einen kurzen von einem langen Bon. */
const MIN_BETRAEGE = 2;

/**
 * Um welchen Faktor der groesste Betrag die Summe ALLER UEBRIGEN hoechstens
 * uebersteigen darf, bevor der Text als Fragment gilt.
 *
 * Warum gegen die uebrigen und nicht gegen die Gesamtsumme: Auf einem Kassenbon
 * entspricht die Endsumme ungefaehr der Summe der Positionen — der groesste Betrag ist
 * also hoechstens etwa so gross wie alle anderen zusammen. Fehlen die Positionen, steht
 * eine grosse Zahl allein da.
 *
 * GEMESSEN am 2026-09-16 an den sieben Vorlagen in `tests/fixtures/ocr/` plus den
 * Kunstbeispielen der Testdatei:
 *
 *   die vier lesbaren Bons      0,12 - 0,17
 *   PaddleOCR mit Grenze hoch   0,16
 *   kurzer Bon OHNE Summenzeile 1,06   <- hoechster gueltiger Wert
 *   Fragment mit falscher
 *   Endsumme (48,61 statt 40,01) 3,13  <- niedrigster ungueltiger Wert
 *
 * Die Grenze liegt bei 2 und damit ungefaehr in der Mitte: fast doppelt so hoch wie der
 * hoechste gueltige Wert, gut ein Drittel unter dem Fragment. Sie ist BEWUSST nicht auf
 * 3 gesetzt — das waere nur vier Prozent unter dem gemessenen Fragment und damit kein
 * Abstand, sondern ein Zufall.
 *
 * Zwei Irrwege, die hier stehen bleiben, damit sie niemand wiederholt: Ein erster
 * Entwurf verglich den groessten Betrag gegen die GESAMTSUMME statt gegen die uebrigen
 * und haette den kurzen Bon ohne Summenzeile abgewiesen — ein Tuersteher, der einen
 * gueltigen Bon abweist, hat ein falsches Kriterium, nicht der Bon. Und der Abstand zum
 * Fragment wurde zunaechst auf 27,9 geschaetzt statt gemessen; der wirkliche Wert ist
 * 3,13, also fast zehnmal kleiner.
 */
export const MAX_UEBERHANG_GROESSTER_BETRAG = 2;

/** Anteil, den die uebrigen Betraege (ohne Kopien des groessten) mindestens ausmachen. */
const MIN_ANTEIL_POSITIONEN_BEI_WIEDERHOLTER_SUMME = 0.5;

export type OcrQualitaet = {
  /** Das Gesamturteil: darf der Text an das Modell weitergereicht werden? */
  brauchbar: boolean;
  /** Enthält der Text ein Schlüsselwort der Endsumme? */
  hatSummenzeile: boolean;
  /** Wie viele Beträge im Format `1,29` (oder `1.29`) wurden gefunden? */
  anzahlBetraege: number;
  /** Enthält der Text ein Kauf- oder TSE-Datum? */
  hatDatum: boolean;
  /**
   * Steht der groesste Betrag mehrfach da — und stehen darunter auch Positionen (siehe
   * MIN_ANTEIL_POSITIONEN_BEI_WIEDERHOLTER_SUMME)? Auf einem Kassenbon ist der wiederholte
   * groesste Betrag fast immer die Endsumme (Summenzeile, Zahlungszeile, Steuerblock). Ein
   * zweites Zeichen fuer „das ist ein Bon", wenn die Summenzeile angeschnitten und das
   * Datum abgeschnitten ist.
   */
  groessterBetragMehrfach: boolean;
  /**
   * Der groesste Betrag geteilt durch die Summe aller uebrigen (ohne Datumstreffer).
   * `null`, wenn gar keine Betraege gefunden wurden. Ein grosser Wert heisst: ein
   * einzelner Betrag steht fast allein da — die Positionen fehlen, der Text ist ein
   * Fragment mit einer Summe obendrauf.
   */
  ueberhangGroessterBetrag: number | null;
};

/**
 * Eine ZWEITE Lesart der Betraege, nur fuer den Ueberhang.
 *
 * Gemessen am 08.12.2026 (Erkennung optimieren) an den Bons, die an „ein einzelner Betrag
 * ueberragt alle uebrigen“ scheiterten — alle drei waren lesbar:
 *  - PaddleOCR klebt das Steuerkennzeichen an den Preis („2,49A“, „1,10AW“). `BETRAG_REGEX`
 *    verlangt danach eine Wortgrenze und ueberging diese Preise; uebrig blieb die Endsumme
 *    gegen ein paar Reste. Getrennt wird wie in `reihen.ts` (`kastenText`).
 *  - Der Kartenzahlungs-Fuss druckt „AS-Zeit 11.11. 0007500“. Der Datumsrest „11.11.“ hat
 *    kein Jahr, `DATUM_REGEX` erkennt ihn nicht, und er galt als Betrag von 11,11. Ein Preis
 *    endet nie mit einem Punkt — „TT.MM.“ faellt in dieser Lesart weg.
 * Nur als zweite Lesart, nicht als Ersatz: an zwei lesbaren Bons des Pruefsatzes brachte das
 * Abtrennen OCR-Klebereste als riesige Betraege herein („…b690,41A“ → 690,41) und haette sie
 * abgewiesen. Ein Fragment ueberhaengt in BEIDEN Lesarten — ihm fehlen die Positionen, nicht
 * die Lesart. `anzahlBetraege` und „groesster Betrag mehrfach“ bleiben, wie sie gemessen sind.
 */
function betraegeMitAbgetrenntemKennzeichen(text: string): number[] {
  return betraegeInCent(
    text
      .replace(/(?<![\d.,])\d{1,2}\.\d{1,2}\.(?![\d.,])/g, ' ')
      .replace(/(\d\s*[.,]\s*\d{2})(?=(?:[A-C]W?|EUR)\b)/g, '$1 ')
  );
}

/** Groesster Betrag geteilt durch die Summe aller uebrigen; `null` ohne Betraege. */
function ueberhang(werte: number[]): number | null {
  if (werte.length === 0) return null;
  const groesster = Math.max(...werte);
  const uebrige = werte.reduce((a, b) => a + b, 0) - groesster;
  // Ein einziger Betrag ohne jeden anderen ist der Grenzfall dieser Regel: dann gibt es
  // nichts, wogegen sich der Ueberhang messen liesse. Er gilt als beherrschend —
  // Unendlich statt einer Division durch null.
  return uebrige > 0 ? groesster / uebrige : Number.POSITIVE_INFINITY;
}

export function pruefeOcrQualitaet(text: string): OcrQualitaet {
  const hatSummenzeile = SUMMENZEILE_REGEX.test(text);
  const anzahlBetraege = text.match(BETRAG_REGEX)?.length ?? 0;
  const hatDatum = DATUM_REGEX.test(text);

  const werte = betraegeInCent(text);
  const groesster = werte.length ? Math.max(...werte) : 0;
  // Die kleinere der beiden Lesarten (siehe betraegeMitAbgetrenntemKennzeichen).
  const lesarten = [ueberhang(werte), ueberhang(betraegeMitAbgetrenntemKennzeichen(text))].filter((u) => u !== null);
  const ueberhangGroessterBetrag = lesarten.length === 0 ? null : Math.min(...lesarten);

  // Mehrfach UND mit Positionen darunter: die Betraege OHNE die Kopien des groessten
  // muessen wenigstens die Haelfte von ihm ausmachen. Sonst genuegten ein Fuss-Fragment
  // („48,61 / Karte 48,61") oder zwei gleiche Preise — und weil die zweite Kopie beim
  // Ueberhang als „uebriger" Betrag zaehlt, griffe auch die Fragment-Pruefung nicht.
  const ohneKopien = werte.filter((w) => w !== groesster).reduce((a, b) => a + b, 0);
  const groessterBetragMehrfach =
    groesster > 0 &&
    werte.filter((w) => w === groesster).length >= 2 &&
    ohneKopien >= groesster * MIN_ANTEIL_POSITIONEN_BEI_WIEDERHOLTER_SUMME;

  const brauchbar =
    anzahlBetraege >= MIN_BETRAEGE &&
    (hatSummenzeile || hatDatum || groessterBetragMehrfach) &&
    (ueberhangGroessterBetrag === null ||
      ueberhangGroessterBetrag <= MAX_UEBERHANG_GROESSTER_BETRAG);

  return { brauchbar, hatSummenzeile, anzahlBetraege, hatDatum, groessterBetragMehrfach, ueberhangGroessterBetrag };
}
