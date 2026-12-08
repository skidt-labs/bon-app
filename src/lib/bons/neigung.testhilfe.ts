/** Erfundene, gedrehte Bons fuer Tests (neigung, reihen, Pruefstand). Kein Produktionscode. */
import type { Ecken } from './neigung';
import type { Kasten } from './reihen';

export const GRAD = Math.PI / 180;

/** Ein Rechteck um den Ursprung gedreht — als Kasten mit Ecken und umschliessendem Rahmen, wie der OCR-Dienst ihn liefert. */
export function gedrehterKasten(text: string, x: number, y: number, b: number, h: number, winkel: number): Kasten {
	const dreh = ([px, py]: [number, number]): [number, number] => [
		px * Math.cos(winkel) - py * Math.sin(winkel),
		px * Math.sin(winkel) + py * Math.cos(winkel)
	];
	const ecken = [dreh([x, y]), dreh([x + b, y]), dreh([x + b, y + h]), dreh([x, y + h])] as Ecken;
	const xs = ecken.map((p) => p[0]);
	const ys = ecken.map((p) => p[1]);
	const box: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
	return { text, box, ecken };
}

/** Sechs Bonzeilen „Name links, Preis rechts“, Zeilenabstand 40, Kastenhoehe 30 — erfunden. */
export function gedrehterBon(winkel: number): Kasten[] {
	const namen = ['BUTTER', 'MILCH 1,5%', 'BROT', 'KAESE', 'EIER', 'APFEL'];
	return namen.flatMap((n, i) => [
		gedrehterKasten(n, 20, 100 + 40 * i, 200, 30, winkel),
		gedrehterKasten(`${i + 1},09`, 600, 100 + 40 * i, 70, 30, winkel)
	]);
}
