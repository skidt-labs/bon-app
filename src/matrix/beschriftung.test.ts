import { describe, it, expect } from 'vitest';
import { beschriftungAus, zielAusBeschriftung } from './beschriftung';

describe('beschriftungAus', () => {
	it.each([
		[{ body: 'IMG_1234.jpg' }, null],
		[{ body: 'zentrale', filename: 'IMG_1.jpg' }, 'zentrale'],
		[{ body: 'bon.pdf', filename: 'bon.pdf' }, null],
		[{ body: 'scan.PDF', filename: 'x.pdf' }, null],
		[{ body: 'privat', filename: 'IMG_9.jpg' }, 'privat'],
		[{}, null]
	])('%j → %s', (inhalt, erwartet) => {
		expect(beschriftungAus(inhalt)).toBe(erwartet);
	});
});

describe('zielAusBeschriftung', () => {
	const eigene = [
		{ householdId: 'h-muster', stichwort: 'musterhaus', standard: true },
		{ householdId: 'h-erika', stichwort: 'erika-weg', standard: false },
		{ householdId: 'h-ohne', stichwort: null, standard: false }
	];
	const alle = ['musterhaus', 'erika-weg', 'nachbarn'];

	it.each([
		[null, { art: 'ok', householdId: 'h-muster', privat: false }],
		['Wocheneinkauf erika-weg', { art: 'ok', householdId: 'h-erika', privat: false }],
		['ERIKA-WEG privat', { art: 'ok', householdId: 'h-erika', privat: true }],
		['für Oma', { art: 'ok', householdId: 'h-muster', privat: false }],
		['privat', { art: 'ok', householdId: 'h-muster', privat: true }],
		['erika-wge', { art: 'unbekannt', wort: 'erika-wge' }],
		['nachbarn', { art: 'fremd', stichwort: 'nachbarn' }],
		['nachbarm', { art: 'unbekannt', wort: 'nachbarm' }],
		['musterhaus erika-weg', { art: 'mehrdeutig' }],
		['musterhaus musterhaus', { art: 'ok', householdId: 'h-muster', privat: false }]
	])('%s', (text, erwartet) => {
		expect(zielAusBeschriftung(text, eigene, alle)).toEqual(erwartet);
	});

	it('ohne Standard gilt der erste (aelteste) Haushalt', () => {
		expect(zielAusBeschriftung(null, [{ householdId: 'h-alt', stichwort: null, standard: false }, { householdId: 'h-neu', stichwort: null, standard: false }], [])).toEqual({
			art: 'ok',
			householdId: 'h-alt',
			privat: false
		});
	});
});
