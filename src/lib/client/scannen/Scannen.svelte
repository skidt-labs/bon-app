<script lang="ts">
	import BildBearbeiten from '$lib/client/bild/BildBearbeiten.svelte';
	import { enqueueUpload, flushOutbox, pendingCount, describeFlush, autoSyncMessage } from '$lib/client/outbox';
	import { onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import Seite from '$lib/client/geruest/Seite.svelte';
	import { abholen } from './uebergabe';
	import { istPdfDatei, hinweiseVerteilen, sofortLoeschenAnfrage, type BonHinweis } from './hinweise';
	import { grundTexte } from '$lib/bons/hinweise';

	// Nutzer und Haushalt kommen aus dem Layout — diese Komponente zeigen zwei Adressen
	// (/scan und, am Handy, die Eingangstuer /), deshalb als Eigenschaft statt aus einem
	// eigenen Loader.
	let {
		data
	}: {
		data: {
			user: { id: string; displayName: string } | null;
			haushalt: string | null;
			/** 0.16.0 (Layout-Daten): aktiver Haushalt und Rolle dort. */
			haushaltId?: string | null;
			rolle?: string | null;
		};
	} = $props();

	/**
	 * 0.16.0: Schalter „privat“ — Vorgabe aus, dann sehen und pruefen alle im Haushalt den
	 * Bon. Bleibt fuer diese Seite stehen, bis man ihn umlegt. Der Bon-Scanner hat ihn nicht.
	 */
	let privat = $state(false);
	const darfPrivat = $derived(data.rolle !== 'bon_scanner');
	/** Haushalt und Schalter vom Aufnahmezeitpunkt — die Outbox schickt sie spaeter mit. */
	function aufnahme() {
		return { ...(data.haushaltId ? { haushaltId: data.haushaltId } : {}), privat: darfPrivat && privat };
	}
	let file = $state<File | null>(null);
	let img = $state<HTMLImageElement | null>(null);
	let busy = $state(false);
	let message = $state('');
	/** Beim Mehrfach-Upload warten die restlichen Fotos hier und kommen nacheinander dran. */
	let pending = $state<File[]>([]);
	let source = $state<'camera' | 'upload'>('camera');
	/** Fotos, die in der IndexedDB-Outbox auf einen (erneuten) Sendeversuch warten. */
	let waiting = $state(0);

	/**
	 * Warnungen nach dem Hochladen (0.14.0): eine Karte fuer ein einzelnes Foto, eine Liste am
	 * Ende einer Mehrfachauswahl. Nachgesendete Fotos aus der Outbox (onMount) melden nichts.
	 */
	let auswahl = $state(0);
	let karte = $state<BonHinweis | null>(null);
	let sammel = $state<BonHinweis[]>([]);
	let liste = $state(false);
	/** Ids aus der Liste, die schon verworfen sind. */
	let verworfen = $state<string[]>([]);
	let hinweisFehler = $state('');
	let kamera = $state<HTMLInputElement | null>(null);

	function hinweiseAufnehmen(neu: BonHinweis[] | undefined) {
		const r = hinweiseVerteilen(neu, { auswahl, sammel });
		if (r.karte) karte = r.karte;
		sammel = r.sammel;
	}
	/** Ende einer Auswahl: gesammelte Hinweise als Liste zeigen. */
	function auswahlEnde() {
		if (sammel.length > 0) liste = true;
	}
	async function neuFotografieren(id: string) {
		hinweisFehler = '';
		// Die Kamera im selben Klick oeffnen (iOS laesst eine Dateiauswahl nur aus einer
		// Nutzergeste heraus zu), das Loeschen laeuft daneben.
		const loeschen = sofortLoeschenAnfrage(id);
		kamera?.click();
		const fehler = await loeschen;
		// Ueber `message`, nicht unter der Karte: kommt das neue Foto, ist die Karte schon weg —
		// und der Mensch glaubte sonst, der schlechte Bon sei verschwunden (Abschlusspruefung Klein 3).
		if (fehler) message = `Der vorige Bon ließ sich nicht löschen: ${fehler}`;
		karte = null;
	}
	async function verwerfenAusListe(id: string) {
		hinweisFehler = '';
		const fehler = await sofortLoeschenAnfrage(id);
		if (fehler) hinweisFehler = fehler;
		else verworfen = [...verworfen, id];
	}
	function listeSchliessen() {
		liste = false;
		sammel = [];
		verworfen = [];
		hinweisFehler = '';
	}

	/** PDFs gehen ohne Bild bearbeiten direkt in die Outbox (E-Bons sind schon gerade). */
	async function pdfsHochladen(pdfs: File[]) {
		if (!data.user || pdfs.length === 0) return;
		busy = true;
		try {
			for (const p of pdfs) await enqueueUpload(p, 'upload', data.user.id, aufnahme());
			const result = await flushOutbox({ nutzerId: data.user.id });
			waiting = await pendingCount();
			hinweiseAufnehmen(result.hinweise);
			message = describeFlush(result);
		} catch (err) {
			message = err instanceof Error ? err.message : String(err);
		} finally {
			busy = false;
		}
	}

	// Beim Start der Seite (Reload, Return aus dem Hintergrund) und sobald der
	// Browser wieder online ist: alles versuchen loszuschicken, was noch in der
	// Outbox liegt. So verschwindet ein wartender Bon nicht einfach, weil der
	// Nutzer die Seite nie wieder von Hand öffnet - er geht raus, sobald es geht.
	onMount(() => {
		const sync = async () => {
			// Ohne Anmeldung gibt es niemanden, dem die wartenden Fotos gehoeren koennten
			// — dann wird gar nicht erst verschickt (Befund R01).
			if (!data.user) return;
			const result = await flushOutbox({ nutzerId: data.user.id });
			waiting = await pendingCount();
			// Befund R03: hier verschwand eine endgueltige Ablehnung bisher spurlos —
			// der automatische Abgleich wertete das Ergebnis gar nicht aus. Nur
			// melden, wenn wirklich etwas passiert ist, das der Nutzer sonst nicht
			// mitbekaeme (siehe autoSyncMessage-Kommentar in outbox.ts).
			const meldung = autoSyncMessage(result);
			if (meldung) message = meldung;
		};
		sync();
		window.addEventListener('online', sync);
		return () => window.removeEventListener('online', sync);
	});

	// Object-URL des aktuell angezeigten Bilds. Wird freigegeben, sobald das Bild
	// nicht mehr gebraucht wird (hochgeladen, verworfen oder durch das nächste aus
	// der Warteschlange ersetzt) - sonst hält jedes Foto einer Mehrfachauswahl seine
	// Blob-URL (und damit die dahinterliegenden Bilddaten) bis zum Reload offen.
	let objectUrl: string | null = null;

	function releaseImage() {
		if (objectUrl) {
			URL.revokeObjectURL(objectUrl);
			objectUrl = null;
		}
	}

	/** Versucht ein Bild zu dekodieren. false, wenn der Browser es nicht kann
	    (z. B. rohes HEIC außerhalb von iOS/Safari). */
	async function tryLoad(picked: File): Promise<boolean> {
		const url = URL.createObjectURL(picked);
		const image = new Image();
		image.src = url;
		try {
			await image.decode();
		} catch {
			URL.revokeObjectURL(url);
			return false;
		}
		releaseImage();
		objectUrl = url;
		img = image;
		file = picked;
		return true;
	}

	async function loadForCrop(picked: File) {
		let current: File | undefined = picked;
		while (current && !(await tryLoad(current))) {
			message = 'Ein Foto konnte nicht gelesen werden (Format nicht unterstützt) - übersprungen.';
			const [next, ...rest] = pending;
			pending = rest;
			current = next;
		}
		if (!current) {
			releaseImage();
			file = null;
			img = null;
			auswahlEnde();
		}
	}

	async function start(files: File[], from: 'camera' | 'upload') {
		if (files.length === 0) return;
		karte = null;
		listeSchliessen();
		auswahl = files.length;
		const pdfs = files.filter(istPdfDatei);
		const bilder = files.filter((f) => !istPdfDatei(f));
		message = '';
		await pdfsHochladen(pdfs);
		if (bilder.length === 0) {
			auswahlEnde();
			return;
		}
		source = from;
		pending = bilder.slice(1);
		await loadForCrop(bilder[0]);
	}

	async function pick(event: Event, from: 'camera' | 'upload') {
		const input = event.target as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		if (files.length === 0) return;
		await start(files, from);
		input.value = ''; // sonst feuert die Auswahl derselben Datei kein change-Event
	}

	// Fotos aus den Knoepfen Kamera/Datei der Leiste unten (uebergabe.ts). afterNavigate
	// statt onMount: steht man schon auf /scan, baut goto('/scan') die Seite nicht neu
	// auf — afterNavigate laeuft trotzdem, beim ersten Aufbau wie bei jeder Navigation.
	afterNavigate(() => {
		const bereit = abholen();
		if (bereit) void start(bereit.dateien, bereit.quelle);
	});

	/** Der fertige, entzerrte Bon kommt aus BildBearbeiten. */
	async function upload(blob: Blob) {
		if (!img) return;
		busy = true;
		message = '';
		try {

			// Erst in die Outbox (IndexedDB), dann erst versuchen zu senden: das
			// Foto ist ab hier gesichert, selbst wenn der Flush direkt scheitert
			// oder der Browser die Seite mitten im Upload entlädt. So verschwindet
			// nie ein aufgenommenes Foto, nur weil das Netz genau in diesem
			// Moment weg war (oberstes Prinzip der App, Task 14).
			if (!data.user) throw new Error('Nicht angemeldet');
			await enqueueUpload(blob, source, data.user.id, aufnahme());
			const result = await flushOutbox({ nutzerId: data.user.id });
			waiting = await pendingCount();
			hinweiseAufnehmen(result.hinweise);
			file = null;
			img = null;

			if (pending.length > 0) {
				const [next, ...rest] = pending;
				pending = rest;
				message = `${describeFlush(result)} (noch ${rest.length + 1} aus dieser Auswahl)`;
				await loadForCrop(next);
			} else {
				releaseImage();
				message = describeFlush(result);
				auswahlEnde();
			}
		} catch (err) {
			message = err instanceof Error ? err.message : String(err);
		} finally {
			busy = false;
		}
	}

	function cancel() {
		releaseImage();
		img = null;
		file = null;
		// Schon hochgeladene schwierige Fotos dieser Auswahl nicht verschweigen (Klein 1).
		pending = [];
		auswahlEnde();
	}
</script>


{#if !data.user}
	<main class="mx-auto flex min-h-dvh max-w-md flex-col bg-flaeche font-sans text-tinte">
		<div class="flex flex-1 flex-col justify-center p-5">
			<a
				href="/auth/login"
				class="flex h-14 items-center justify-center rounded-2xl bg-marine px-4 text-center text-lg font-semibold text-white"
			>
				Anmelden
			</a>
		</div>
	</main>
{:else}
	<Seite
		titel="Scannen"
		untertitel="Kamera an der Kasse, Galerie für vorhandene Fotos"
		haushalt={data.haushalt}
		nutzer={data.user.displayName}
	>
	{#if !img}

		<!-- Die zwei Eingänge, gleichrangig und gross -->
		<div class="flex flex-col gap-3 pt-1">
			<label
				class="flex h-24 cursor-pointer items-center gap-4 rounded-2xl bg-marine px-5 text-white"
			>
				<svg
					width="30"
					height="30"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="shrink-0"
					aria-hidden="true"
					><path
						d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"
					/><circle cx="12" cy="13" r="3.5" /></svg
				>
				<span class="flex flex-col gap-0.5">
					<span class="text-lg font-bold">Kamera</span>
					<span class="text-sm opacity-80">an der Kasse, direkt nach dem Zahlen</span>
				</span>
				<input
					bind:this={kamera}
					type="file"
					accept="image/*"
					capture="environment"
					class="hidden"
					onchange={(e) => pick(e, 'camera')}
				/>
			</label>

			<!-- Zweiter, SEPARATER Einstieg. `capture` erzwingt die Kamera und blendet die
			     Galerie aus - beides in einem Feld geht nicht, es braucht zwei Inputs. -->
			<label
				class="flex h-24 cursor-pointer items-center gap-4 rounded-2xl border border-linie-hell bg-white px-5"
			>
				<svg
					width="30"
					height="30"
					viewBox="0 0 24 24"
					fill="none"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
				 class="shrink-0 stroke-marine"
					aria-hidden="true"
					><rect x="3" y="3" width="18" height="18" rx="2.5" /><circle
						cx="8.5"
						cy="8.5"
						r="1.8"
					/><path d="m21 15-5-5L5 21" /></svg
				>
				<span class="flex flex-col gap-0.5">
					<span class="text-lg font-bold">Aus der Galerie</span>
					<span class="text-sm text-gedaempft">mehrere auf einmal, auch lange Bons und PDFs</span>
				</span>
				<input
					type="file"
					accept="image/*,application/pdf"
					multiple
					class="hidden"
					onchange={(e) => pick(e, 'upload')}
				/>
			</label>

			{#if darfPrivat}
				<label class="flex items-center gap-3 px-1 text-sm">
					<input type="checkbox" bind:checked={privat} class="h-5 w-5" />
					<span>
						<span class="font-bold">privat</span>
						<span class="text-gedaempft">— nur ich sehe diesen Bon</span>
					</span>
				</label>
			{/if}
		</div>

	{:else}
		<!-- Seit 30.09.2026: Rand erkennen, echt entzerren, drehen (bild/BildBearbeiten.svelte).
		     Vorher schnitten die vier Punkte nur das umschliessende Rechteck aus. -->
		<div class="p-4">
			<BildBearbeiten
				bild={img}
				hauptText={busy ? 'Lädt hoch …' : 'Passt, hochladen'}
				beschaeftigt={busy}
				onfertig={upload}
				onabbrechen={cancel}
				guetePruefen
			/>
		</div>
	{/if}

	<!-- Ausserhalb des if/else oben, damit ein wartender Bon auf JEDEM Bildschirm
	     sichtbar bleibt (Menü, Zuschnitt) - nicht nur direkt nach dem Auslösen. -->
	{#if waiting > 0}
		<div class="mt-4 flex items-center gap-3 rounded-2xl bg-bernstein-flaeche px-4 py-3.5">
			<svg
				width="20"
				height="20"
				viewBox="0 0 24 24"
				fill="none"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			 class="shrink-0 stroke-bernstein-strich"
				aria-hidden="true"><path d="M12 7v5l3 2" /><circle cx="12" cy="12" r="9" /></svg
			>
			<p class="flex-1 text-sm leading-snug text-[#6b5227]">
				<strong class="text-bernstein"
					>{waiting} {waiting === 1 ? 'Bon wartet' : 'Bons warten'} auf Upload.</strong
				>
				Sie gehen raus, sobald wieder Netz da ist.
			</p>
		</div>
	{/if}

	{#if karte}
		<!-- Warnkarte nach einem einzelnen Foto (0.14.0): sofort neu fotografieren, solange der
		     Bon noch in der Hand ist — oder behalten, dann laeuft er wie bisher. -->
		<div class="mt-4 grid gap-3 rounded-2xl bg-bernstein-flaeche p-4" role="alert">
			<div class="flex gap-3">
				<img src="/receipts/{karte.id}/image?vorschau" alt="Vorschau des Bons" class="h-20 w-14 shrink-0 rounded-lg bg-white object-cover" />
				<div class="grid content-start gap-1">
					<b class="text-[15px] text-bernstein">Dieser Bon sieht schwierig aus</b>
					<p class="text-sm text-[#6b5227]">{grundTexte(karte.gruende)}. Lieber neu fotografieren?</p>
				</div>
			</div>
			{#if hinweisFehler}<p class="text-sm font-semibold text-rot-dunkel">{hinweisFehler}</p>{/if}
			<div class="flex flex-wrap gap-2">
				<button type="button" class="flex-1 rounded-xl bg-marine px-4 py-2.5 text-sm font-bold text-white" onclick={() => neuFotografieren(karte!.id)}
					>Neu fotografieren</button
				>
				<button type="button" class="flex-1 rounded-xl border border-linie bg-papier px-4 py-2.5 text-sm font-bold" onclick={() => (karte = null)}
					>Behalten</button
				>
			</div>
		</div>
	{/if}

	{#if liste}
		<!-- Am Ende einer Mehrfachauswahl: alle auffaelligen auf einmal (0.14.0). -->
		<div class="mt-4 grid gap-3 rounded-2xl bg-bernstein-flaeche p-4" role="alert">
			<b class="text-[15px] text-bernstein">
				{sammel.length} von {auswahl} {auswahl === 1 ? 'Foto sieht' : 'Fotos sehen'} schwierig aus
			</b>
			<ul class="grid gap-2">
				{#each sammel as h (h.id)}
					<li class="flex items-center gap-3 rounded-xl bg-papier p-2">
						<img src="/receipts/{h.id}/image?vorschau" alt="Vorschau" class="h-14 w-10 shrink-0 rounded bg-white object-cover" />
						<span class="min-w-0 flex-1 text-[13px] text-gedaempft">{grundTexte(h.gruende)}</span>
						{#if verworfen.includes(h.id)}
							<span class="text-[13px] font-semibold text-gedaempft">verworfen</span>
						{:else}
							<button type="button" class="rounded-lg border border-linie px-2.5 py-1.5 text-[13px] font-bold text-rot-dunkel" onclick={() => verwerfenAusListe(h.id)}
								>Verwerfen</button
							>
						{/if}
					</li>
				{/each}
			</ul>
			{#if hinweisFehler}<p class="text-sm font-semibold text-rot-dunkel">{hinweisFehler}</p>{/if}
			<button type="button" class="rounded-xl border border-linie bg-papier px-4 py-2.5 text-sm font-bold" onclick={listeSchliessen}
				>{verworfen.length ? 'Fertig' : 'Alle behalten'}</button
			>
		</div>
	{/if}

	{#if message}<p class="pt-4 text-sm text-gedaempft">{message}</p>{/if}
	</Seite>
{/if}
