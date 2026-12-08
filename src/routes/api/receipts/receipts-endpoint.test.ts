import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

// $lib/server/db/schema hat keine Nebenwirkungen (reine Tabellendefinitionen) und wird
// bewusst NICHT gemockt: eq(receipts.id, ...) im Handler braucht ein echtes Column-Objekt,
// kein Fake dafür.
//
// $lib/server/db, $lib/server/storage/images und $lib/server/queue/boss werden gemockt,
// damit der Handler ohne laufende Datenbank und ohne echten pg-boss getestet werden kann.
const mocks = vi.hoisted(() => ({
	storeReceiptImage: vi.fn(),
	enqueueExtraction: vi.fn(),
	insertReturning: vi.fn(),
	updateSet: vi.fn(),
	updateWhere: vi.fn(),
	loescheBilder: vi.fn(async (_pfade: string[]) => {}),
	leseBild: vi.fn(async (_p: string) => Buffer.from('gespeichert')),
	vorabLesen: vi.fn(async (..._a: unknown[]): Promise<unknown> => null),
	pdfVerarbeiten: vi.fn(),
	storePdf: vi.fn(async () => '2026/09/x.pdf'),
	insertValues: vi.fn(),
	selectWhere: vi.fn(async (): Promise<unknown[]> => []),
	mitgliedschaftenLaden: vi.fn(async (_u: string): Promise<unknown[]> => [])
}));

vi.mock('$lib/server/haushalt/mitglieder', () => ({ mitgliedschaftenLaden: mocks.mitgliedschaftenLaden }));

// 0.14.0: Poppler hat eigene Tests (einlesen/pdf.test.ts, pdf.real.test.ts).
vi.mock('$lib/server/einlesen/pdf', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/einlesen/pdf')>();
	return { ...actual, pdfVerarbeiten: mocks.pdfVerarbeiten };
});

// 0.14.0: die Vorab-Lesung hat eigene Tests (einlesen/vorablesen.test.ts). Hier zaehlt, was
// der Endpunkt mit ihrem Ergebnis macht. Vorgabe: keine Lesung (wie Frist abgelaufen).
vi.mock('$lib/server/einlesen/vorablesen', () => ({
	vorabLesen: mocks.vorabLesen,
	vorabAnbieter: () => ({ ocr: { name: 'paddleocr', lies: vi.fn() }, mitBoxen: true })
}));

// istSystemfehler() bleibt die ECHTE Implementierung (reine Funktion, ohne
// Seiteneffekte) — nur storeReceiptImage wird gemockt. Der Handler ruft
// istSystemfehler() im catch-Zweig auf; ein reiner Stub-Export ohne diese Funktion
// liesse den Handler dort mit einem rohen TypeError abbrechen statt mit dem
// erwarteten 422/503.
vi.mock('$lib/server/storage/images', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/storage/images')>();
	return { ...actual, storeReceiptImage: mocks.storeReceiptImage, loescheBilder: mocks.loescheBilder, leseBild: mocks.leseBild, storePdf: mocks.storePdf };
});

vi.mock('$lib/server/queue/boss', () => ({
	enqueueExtraction: mocks.enqueueExtraction
}));

vi.mock('$lib/server/db', () => ({
	db: {
		select: () => ({ from: () => ({ where: mocks.selectWhere }) }),
		insert: () => ({
			values: (v: unknown) => {
				mocks.insertValues(v);
				return { returning: mocks.insertReturning };
			}
		}),
		update: () => ({
			set: (data: unknown) => {
				mocks.updateSet(data);
				return { where: mocks.updateWhere };
			}
		})
	}
}));

import { POST } from './+server';

function fakeEvent(source: string, inhalt: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2, 3, 4]), uploadId?: string) {
	const form = new FormData();
	if (uploadId) form.append('upload_id', uploadId);
	form.append('image', new File([inhalt], 'test.jpg', { type: 'image/jpeg' }));
	form.append('source', source);
	const request = new Request('http://bon.local/api/receipts', { method: 'POST', body: form });
	const locals = {
		user: { id: 'user-1', email: 'a@example.com', displayName: 'A B', householdId: 'household-1' },
		zugriff: { haushaltId: 'household-1', nutzerId: 'user-1', rolle: 'mitglied' as const }
	};
	// RequestEvent trägt noch viele weitere, hier ungenutzte Felder (cookies, fetch, ...) -
	// der Handler liest nur request und locals.
	return { request, locals } as unknown as Parameters<typeof POST>[0];
}

describe('POST /api/receipts – enqueue-Fehlerpfad', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({
			imagePath: '2026/09/x.webp',
			thumbPath: '2026/09/x.thumb.webp'
		});
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.updateWhere.mockResolvedValue(undefined);
	});

	// Stand frueher auf 503. Aus der Abschlusspruefung: Ein Fehlerstatus heisst fuer die
	// Offline-Warteschlange "spaeter erneut versuchen" — der naechste Durchgang laedt
	// DASSELBE Foto ein zweites Mal hoch und erzeugt einen Doppel-Bon zusaetzlich zur
	// Karteileiche. Der Bon liegt aber samt Bild schon auf dem Server; fehlgeschlagen
	// ist nur der Hintergrundauftrag, und den bringt ein erneuter Upload nicht zurueck.
	// 201 mit `queued: false` sagt die Wahrheit, sichtbar ueber Status `failed`.
	it('markiert den Bon als failed und meldet queued:false, wenn enqueueExtraction fehlschlägt', async () => {
		mocks.enqueueExtraction.mockRejectedValue(new Error('pg-boss ist nicht erreichbar'));

		const res = await POST(fakeEvent('upload'));
		expect(res.status).toBe(201);
		await expect(res.json()).resolves.toEqual({ id: 'receipt-1', queued: false });

		expect(mocks.updateSet).toHaveBeenCalledTimes(1);
		const [setArg] = mocks.updateSet.mock.calls[0] as [{ status: string; failureReason: string }];
		expect(setArg.status).toBe('failed');
		expect(typeof setArg.failureReason).toBe('string');
		expect(setArg.failureReason.length).toBeGreaterThan(0);

		expect(mocks.updateWhere).toHaveBeenCalledTimes(1);
	});

	it('aktualisiert nichts und gibt 201 zurück, wenn enqueueExtraction erfolgreich ist', async () => {
		mocks.enqueueExtraction.mockResolvedValue(undefined);

		const response = await POST(fakeEvent('upload'));

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toEqual({ id: 'receipt-1', queued: true });
		expect(mocks.updateSet).not.toHaveBeenCalled();
		expect(mocks.updateWhere).not.toHaveBeenCalled();
	});
});

// Befund R03: der Handler behandelte JEDE Exception aus storeReceiptImage pauschal
// als 422 und liess die Outbox (siehe outbox.ts, PERMANENTLY_REJECTED) die einzige
// Kopie des Fotos loeschen — auch bei einem Systemfehler (volle Platte), an dem das
// Bild selbst unversehrt ist. Der Prüfer hat das mit injiziertem ENOSPC reproduziert.
describe('POST /api/receipts – Fehler beim Speichern des Bilds', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('meldet 503 bei einem Systemfehler (ENOSPC) — die Outbox soll das Foto behalten', async () => {
		mocks.storeReceiptImage.mockRejectedValue(
			Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
		);

		let caught: unknown;
		try {
			await POST(fakeEvent('upload'));
		} catch (err) {
			caught = err;
		}
		expect(isHttpError(caught, 503)).toBe(true);
	});

	// Sammelfassung N2: eine Pruefung fuer alle Wege — ein nicht eigens bedachter Errno-Code
	// (hier ESTALE) ist ein Systemfehler, kein kaputtes Bild. Vorher 422: Foto weg.
	it('meldet 503 auch bei einem nicht eigens bedachten Errno-Code (ESTALE)', async () => {
		mocks.storeReceiptImage.mockRejectedValue(Object.assign(new Error('stale file handle'), { code: 'ESTALE' }));
		let caught: unknown;
		try {
			await POST(fakeEvent('upload'));
		} catch (err) {
			caught = err;
		}
		expect(isHttpError(caught, 503)).toBe(true);
	});

	it('meldet weiterhin 422 bei einem Dekodierfehler ohne .code — die Outbox darf aufraeumen', async () => {
		mocks.storeReceiptImage.mockRejectedValue(new Error('Input buffer contains unsupported image format'));

		let caught: unknown;
		try {
			await POST(fakeEvent('upload'));
		} catch (err) {
			caught = err;
		}
		expect(isHttpError(caught, 422)).toBe(true);
	});
});

// Sammelfassung 4.2: scheitert das Anlegen der Bon-Zeile, zeigt nichts auf die gerade
// gespeicherten Dateien — sie werden wieder geloescht, statt verwaist liegen zu bleiben.
describe('POST /api/receipts – Anlegen scheitert nach dem Speichern', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({ imagePath: '2026/09/x.webp', thumbPath: '2026/09/x.thumb.webp' });
	});

	it('loescht die frisch gespeicherten Dateien und reicht den Fehler weiter', async () => {
		mocks.insertReturning.mockRejectedValue(new Error('Verbindung weg'));
		await expect(POST(fakeEvent('upload'))).rejects.toThrow('Verbindung weg');
		expect(mocks.loescheBilder).toHaveBeenCalledWith(['2026/09/x.webp', '2026/09/x.thumb.webp']);
		expect(mocks.enqueueExtraction).not.toHaveBeenCalled();
	});

	it('loescht nichts, wenn der Bon steht — auch nicht, wenn nur das Einreihen scheitert', async () => {
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.updateWhere.mockResolvedValue(undefined);
		mocks.enqueueExtraction.mockRejectedValue(new Error('pg-boss ist nicht erreichbar'));
		const res = await POST(fakeEvent('upload'));
		expect(res.status).toBe(201);
		expect(mocks.loescheBilder).not.toHaveBeenCalled();
	});
});

describe('POST /api/receipts – Vorab-Lesung (0.14.0)', () => {
	const lesung = { bildPfad: '2026/09/x.webp', text: 'T', zeilen: null, lauf: { engine: 'paddleocr', durationMs: 1, options: {} }, quelle: 'ocr' };
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({ imagePath: '2026/09/x.webp', thumbPath: '2026/09/x.thumb.webp' });
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.enqueueExtraction.mockResolvedValue(undefined);
	});

	it('liest das GESPEICHERTE Bild und reiht die Lesung mit ein', async () => {
		mocks.vorabLesen.mockResolvedValue({ lesung, gruende: [] });
		const res = await POST(fakeEvent('camera'));
		expect(mocks.leseBild).toHaveBeenCalledWith('2026/09/x.webp');
		expect(mocks.vorabLesen.mock.calls[0][1]).toBe('2026/09/x.webp');
		expect(mocks.enqueueExtraction).toHaveBeenCalledWith('receipt-1', { vorab: lesung });
		expect(await res.json()).toEqual({ id: 'receipt-1', queued: true });
	});

	it('mit Gruenden: hinweis in der Antwort', async () => {
		mocks.vorabLesen.mockResolvedValue({ lesung, gruende: ['keine_endsumme', 'kein_datum'] });
		const res = await POST(fakeEvent('camera'));
		expect(await res.json()).toEqual({ id: 'receipt-1', queued: true, hinweis: { gruende: ['keine_endsumme', 'kein_datum'] } });
	});

	// Review Focus 3: Frist abgelaufen → wie heute, der Worker liest selbst.
	it('ohne Lesung (Frist, Fehler): kein Hinweis, Auftrag ohne vorab', async () => {
		mocks.vorabLesen.mockResolvedValue(null);
		const res = await POST(fakeEvent('camera'));
		expect(mocks.enqueueExtraction).toHaveBeenCalledWith('receipt-1');
		expect(await res.json()).toEqual({ id: 'receipt-1', queued: true });
	});

	it('wirft die Vorab-Lesung (oder das Lesen der Datei), geht es ohne weiter', async () => {
		mocks.leseBild.mockRejectedValueOnce(new Error('weg'));
		const res = await POST(fakeEvent('camera'));
		expect(res.status).toBe(201);
		expect(mocks.enqueueExtraction).toHaveBeenCalledWith('receipt-1');
	});
});

describe('POST /api/receipts – PDF (0.14.0)', () => {
	const PDF = new Uint8Array(Buffer.from('%PDF-1.4\nAttrappe'));
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({ imagePath: '2026/09/x.webp', thumbPath: '2026/09/x.thumb.webp' });
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.enqueueExtraction.mockResolvedValue(undefined);
		mocks.storePdf.mockResolvedValue('2026/09/x.pdf');
	});

	it('rendert, speichert Bild und PDF, liest mit der Textebene, legt den Bon mit pdfPath an', async () => {
		mocks.pdfVerarbeiten.mockResolvedValue({ ok: true, bild: Buffer.from('bild'), ersteSeite: Buffer.from('s1'), seiten: 1, text: 'TEXT' });
		const res = await POST(fakeEvent('upload', PDF));
		expect(res.status).toBe(201);
		expect(mocks.storeReceiptImage.mock.calls[0][0]).toEqual(Buffer.from('bild'));
		expect(mocks.storeReceiptImage.mock.calls[0][2]).toEqual(Buffer.from('s1'));
		expect(mocks.vorabLesen.mock.calls[0][2]).toMatchObject({ pdfText: 'TEXT' });
		expect(mocks.insertValues.mock.calls[0][0]).toMatchObject({ pdfPath: '2026/09/x.pdf', source: 'upload' });
	});

	it('Passwort: 422 mit Satz, nichts gespeichert', async () => {
		mocks.pdfVerarbeiten.mockResolvedValue({ ok: false, grund: 'passwort' });
		const e = await Promise.resolve().then(() => POST(fakeEvent('upload', PDF))).catch((x) => x);
		expect(isHttpError(e, 422)).toBe(true);
		expect(e.body.message).toBe('Das PDF ist passwortgeschützt.');
		expect(mocks.storeReceiptImage).not.toHaveBeenCalled();
		expect(mocks.storePdf).not.toHaveBeenCalled();
	});

	it('scheitert das Anlegen: Bild UND PDF wieder weg', async () => {
		mocks.pdfVerarbeiten.mockResolvedValue({ ok: true, bild: Buffer.from('bild'), ersteSeite: Buffer.from('s1'), seiten: 1, text: null });
		mocks.insertReturning.mockRejectedValue(new Error('db weg'));
		await Promise.resolve().then(() => POST(fakeEvent('upload', PDF))).catch(() => {});
		expect(mocks.loescheBilder).toHaveBeenCalledWith(['2026/09/x.webp', '2026/09/x.thumb.webp', '2026/09/x.pdf']);
	});
});

// Abschlusspruefung 0.14.0, Wichtig 3: der Upload dauert mit der Vorab-Lesung bis zu 15 s. Verpasst
// ein gesperrtes Handy die Antwort, schickt die Outbox dasselbe Foto noch einmal — mit
// demselben Schluessel. Der Server kennt ihn und antwortet mit dem vorhandenen Bon.
describe('POST /api/receipts – Upload-Schluessel', () => {
	const ID = '3f1c2b4a-1111-4222-8333-444455556666';
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({ imagePath: '2026/09/x.webp', thumbPath: '2026/09/x.thumb.webp' });
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.enqueueExtraction.mockResolvedValue(undefined);
		mocks.selectWhere.mockResolvedValue([]);
	});

	it('bekannter Schluessel: vorhandener Bon, nichts gespeichert, nichts eingereiht', async () => {
		mocks.selectWhere.mockResolvedValue([{ id: 'schon-da' }]);
		const res = await POST(fakeEvent('camera', undefined, ID));
		expect(await res.json()).toEqual({ id: 'schon-da', queued: true });
		expect(mocks.storeReceiptImage).not.toHaveBeenCalled();
		expect(mocks.enqueueExtraction).not.toHaveBeenCalled();
	});

	it('neuer Schluessel: wird mit dem Bon gespeichert', async () => {
		await POST(fakeEvent('camera', undefined, ID));
		expect(mocks.insertValues.mock.calls[0][0]).toMatchObject({ clientUploadId: ID });
	});

	it('Wettlauf (gleicher Schluessel zugleich): Dateien weg, vorhandener Bon', async () => {
		mocks.selectWhere.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'der-andere' }]);
		mocks.insertReturning.mockRejectedValue(Object.assign(new Error('dup'), { code: '23505', constraint: 'receipts_client_upload_unique' }));
		const res = await POST(fakeEvent('camera', undefined, ID));
		expect(await res.json()).toEqual({ id: 'der-andere', queued: true });
		expect(mocks.loescheBilder).toHaveBeenCalledWith(['2026/09/x.webp', '2026/09/x.thumb.webp']);
		expect(mocks.enqueueExtraction).not.toHaveBeenCalled();
	});

	it('kein gueltiger Schluessel: wie bisher', async () => {
		await POST(fakeEvent('camera', undefined, 'kein-uuid'));
		expect(mocks.selectWhere).not.toHaveBeenCalled();
		expect(mocks.insertValues.mock.calls[0][0]).not.toHaveProperty('clientUploadId');
	});
});

describe('POST /api/receipts – Haushalt und privat (0.16.0)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.storeReceiptImage.mockResolvedValue({ imagePath: '2026/12/x.webp', thumbPath: '2026/12/x.thumb.webp' });
		mocks.insertReturning.mockResolvedValue([{ id: 'receipt-1' }]);
		mocks.enqueueExtraction.mockResolvedValue(undefined);
		mocks.mitgliedschaftenLaden.mockResolvedValue([
			{ householdId: 'household-1', name: 'Eins', rolle: 'mitglied', standard: true },
			{ householdId: '0b6c3d8e-2f4a-4c1b-9e7d-5a6b7c8d9e0f', name: 'Zwei', rolle: 'bon_scanner', standard: false }
		]);
	});

	function ereignis(felder: Record<string, string>, rolle: 'mitglied' | 'bon_scanner' = 'mitglied') {
		const form = new FormData();
		form.append('image', new File([new Uint8Array([1, 2, 3, 4])], 'test.jpg', { type: 'image/jpeg' }));
		form.append('source', 'camera');
		for (const [k, v] of Object.entries(felder)) form.append(k, v);
		const request = new Request('http://bon.local/api/receipts', { method: 'POST', body: form });
		const locals = {
			user: { id: 'user-1', householdId: 'household-1' },
			zugriff: { haushaltId: 'household-1', nutzerId: 'user-1', rolle }
		};
		return { request, locals } as unknown as Parameters<typeof POST>[0];
	}

	async function fang(p: unknown) {
		try {
			await p;
		} catch (e) {
			return e;
		}
		return null;
	}

	const angelegt = () => mocks.insertValues.mock.calls.map((c) => c[0] as Record<string, unknown>).find((v) => 'imagePath' in v);

	it('ohne haushalt → aktiver Haushalt, geteilt', async () => {
		const res = await POST(ereignis({}));
		expect(res.status).toBe(201);
		expect(angelegt()).toMatchObject({ householdId: 'household-1', sichtbarkeit: 'geteilt' });
	});

	it('privat=1 als Mitglied → privat, privatGewuenscht', async () => {
		await POST(ereignis({ privat: '1' }));
		expect(angelegt()).toMatchObject({ sichtbarkeit: 'privat', privatGewuenscht: true });
	});

	it('haushalt eines anderen Haushalts, in dem ich Mitglied bin → Bon dort, mit meiner Rolle dort', async () => {
		const e = await fang(POST(ereignis({ haushalt: '0b6c3d8e-2f4a-4c1b-9e7d-5a6b7c8d9e0f', privat: '1' })));
		// Dort bin ich Bon-Scanner: privat geht dort nicht — Beweis, dass die Rolle von dort gilt.
		expect(isHttpError(e, 400)).toBe(true);
		expect(mocks.insertValues).not.toHaveBeenCalled();
		const ok = await POST(ereignis({ haushalt: '0b6c3d8e-2f4a-4c1b-9e7d-5a6b7c8d9e0f' }));
		expect(ok.status).toBe(201);
		expect(angelegt()).toMatchObject({ householdId: '0b6c3d8e-2f4a-4c1b-9e7d-5a6b7c8d9e0f', sichtbarkeit: 'geteilt' });
	});

	it('haushalt, in dem ich nicht (mehr) Mitglied bin → 403, nichts gespeichert', async () => {
		const e = await fang(POST(ereignis({ haushalt: '9f1e2d3c-4b5a-4968-8776-655443322110' })));
		expect(isHttpError(e, 403)).toBe(true);
		expect(mocks.storeReceiptImage).not.toHaveBeenCalled();
		expect(mocks.insertValues).not.toHaveBeenCalled();
	});

	it('privat=1 als Bon-Scanner → 400 mit Meldung', async () => {
		const e = await fang(POST(ereignis({ privat: '1' }, 'bon_scanner')));
		expect(isHttpError(e, 400)).toBe(true);
		expect((e as { body: { message: string } }).body.message).toBe('Als Bon-Scanner kannst du nicht privat hochladen.');
		expect(mocks.storeReceiptImage).not.toHaveBeenCalled();
	});
});
