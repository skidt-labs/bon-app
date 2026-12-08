import { describe, it, expect } from 'vitest';
import { haendlerAngleichen, haendlerAngleichung, haendlerBekannt } from './haendler-angleichen';

const bekannte = ['Musterladen Nord', 'Beispielmarkt GmbH', 'Muster-Apotheke', 'Testmarkt'];

describe('haendlerAngleichen', () => {
	it('nimmt den bekannten Namen, wenn nur Leerzeichen fehlen', () => {
		expect(haendlerAngleichen('MusterladenNord', bekannte)).toBe('Musterladen Nord');
	});

	it('nimmt den bekannten Namen bei bis zu zwei verlesenen Zeichen', () => {
		expect(haendlerAngleichen('Musterladcn Nond', bekannte)).toBe('Musterladen Nord');
		expect(haendlerAngleichen('0uster-Apotheke', bekannte)).toBe('Muster-Apotheke');
		expect(haendlerAngleichen('BEISPIELMARKTGMBH', bekannte)).toBe('Beispielmarkt GmbH');
	});

	it('lässt einen schon bekannten Namen, wie er ist', () => {
		expect(haendlerAngleichen('musterladen nord', bekannte)).toBe('musterladen nord');
	});

	it('gleicht nie an, wenn sich Ziffern unterscheiden (andere Filiale)', () => {
		expect(haendlerAngleichen('Tankstelle Filiale 4712', ['Tankstelle Filiale 4711'])).toBe('Tankstelle Filiale 4712');
	});

	it('sagt, wie angeglichen wurde: kompakt gleich oder nur nah', () => {
		expect(haendlerAngleichung('MusterladenNord', bekannte)).toEqual({ name: 'Musterladen Nord', art: 'kompakt' });
		expect(haendlerAngleichung('Musterladcn Nond', bekannte)).toEqual({ name: 'Musterladen Nord', art: 'nah' });
		expect(haendlerAngleichung('Fremdladen Süd', bekannte)).toEqual({ name: 'Fremdladen Süd', art: null });
	});

	it('rät nicht bei kurzen Namen', () => {
		expect(haendlerAngleichen('Tstmarkt', ['Testmarkt'])).toBe('Tstmarkt');
		expect(haendlerAngleichen('DI', ['LIDL'])).toBe('DI');
	});

	it('rät nicht, wenn zwei bekannte Namen gleich nah sind', () => {
		expect(haendlerAngleichen('Musterladen Nxrd', ['Musterladen Nord', 'Musterladen Nerd'])).toBe('Musterladen Nxrd');
	});

	it('lässt fremde Namen und null unverändert', () => {
		expect(haendlerAngleichen('Ganz anderer Laden', bekannte)).toBe('Ganz anderer Laden');
		expect(haendlerAngleichen(null, bekannte)).toBeNull();
	});
});

describe('haendlerBekannt', () => {
	it('vergleicht normalisiert', () => {
		expect(haendlerBekannt('MUSTERLADEN NORD.', bekannte)).toBe(true);
		expect(haendlerBekannt('Musterladen Süd', bekannte)).toBe(false);
		expect(haendlerBekannt(null, bekannte)).toBe(false);
	});
});
