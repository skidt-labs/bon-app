/**
 * Was ein Bon-Scanner aufrufen darf (0.16.0, Entwurf 2026-12-04-haushalte, „Bon-Scanner“).
 *
 * Eine ERLAUBNISLISTE, keine Sperrliste: eine neue Seite ist fuer den Scanner zu, bis sie
 * hier ausdruecklich steht. Der Scanner laedt hoch, sieht seine eigenen Bons (Liste, Bild,
 * PDF), verwirft eigene Fehlschuesse, wechselt Haushalte, koppelt Matrix und nimmt
 * Einladungen an. Pruefen, Auswertungen, Budgets und Betrieb bleiben zu.
 *
 * `routeId === null` heisst: SvelteKit kennt die Adresse nicht und antwortet selbst 404.
 */
const ERLAUBT: Record<string, ReadonlySet<string> | 'alle'> = {
	'/': 'alle',
	'/scan': 'alle',
	'/receipts': new Set(['GET']),
	'/receipts/[id]/image': new Set(['GET']),
	'/receipts/[id]/pdf': new Set(['GET']),
	'/api/receipts': new Set(['POST']),
	'/api/receipts/[id]/verwerfen': new Set(['POST']),
	// Warnkarte direkt nach dem Hochladen: „Neu fotografieren“ / „Verwerfen“ (Scannen.svelte).
	'/api/receipts/[id]/sofort-loeschen': new Set(['POST']),
	'/settings/household': 'alle',
	'/settings/matrix': 'alle',
	'/api/haushalt/wechseln': new Set(['POST']),
	'/api/haushalt/standard': new Set(['POST']),
	'/einladung/[token]': 'alle',
	'/auth/login': 'alle',
	'/auth/login/oidc': 'alle',
	'/auth/callback': 'alle',
	'/auth/logout': 'alle'
};

export function scannerErlaubt(routeId: string | null, methode: string): boolean {
	if (routeId === null) return true;
	const regel = ERLAUBT[routeId];
	if (regel === undefined) return false;
	return regel === 'alle' || regel.has(methode.toUpperCase());
}
