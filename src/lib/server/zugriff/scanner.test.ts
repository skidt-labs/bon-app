import { describe, it, expect } from 'vitest';
import { scannerErlaubt } from './scanner';

describe('scannerErlaubt', () => {
	it.each([
		['/', 'GET'],
		['/scan', 'GET'],
		['/receipts', 'GET'],
		['/receipts/[id]/image', 'GET'],
		['/receipts/[id]/pdf', 'GET'],
		['/api/receipts', 'POST'],
		['/api/receipts/[id]/verwerfen', 'POST'],
		['/api/receipts/[id]/sofort-loeschen', 'POST'],
		['/settings/household', 'GET'],
		['/settings/household', 'POST'],
		['/settings/matrix', 'GET'],
		['/settings/matrix', 'POST'],
		['/api/haushalt/wechseln', 'POST'],
		['/api/haushalt/standard', 'POST'],
		['/einladung/[token]', 'GET'],
		['/einladung/[token]', 'POST'],
		['/auth/login', 'GET'],
		['/auth/login/oidc', 'GET'],
		['/auth/callback', 'GET'],
		['/auth/logout', 'POST'],
		[null, 'GET']
	])('%s %s → erlaubt', (route, methode) => {
		expect(scannerErlaubt(route, methode)).toBe(true);
	});

	it.each([
		['/dashboard', 'GET'],
		['/inbox', 'GET'],
		['/reports', 'GET'],
		['/reports/bons', 'GET'],
		['/reports/export.csv', 'GET'],
		['/receipts/[id]', 'GET'],
		['/receipts/[id]/vergleich', 'GET'],
		['/api/receipts', 'GET'],
		['/api/receipts/[id]', 'PUT'],
		['/api/receipts/[id]/confirm', 'POST'],
		['/api/receipts/[id]/loeschen', 'POST'],
		['/api/budgets', 'POST'],
		['/settings/budgets', 'GET'],
		['/betrieb', 'GET'],
		['/receipts', 'POST'],
		['/receipts/[id]/image', 'DELETE']
	])('%s %s → verboten', (route, methode) => {
		expect(scannerErlaubt(route, methode)).toBe(false);
	});
});
