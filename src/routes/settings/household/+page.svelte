<script lang="ts">
	import { anzahlBons } from '$lib/bons/anzeige';
	import Seite from '$lib/client/geruest/Seite.svelte';
	import Einstellungsleiste from '$lib/client/geruest/Einstellungsleiste.svelte';
	import { enhance } from '$app/forms';

	let { data, form } = $props();

	const ROLLEN_TEXT: Record<string, string> = {
		besitzer: 'Besitzer',
		verwalter: 'Verwalter',
		mitglied: 'Mitglied',
		bon_scanner: 'Bon-Scanner'
	};

	const FEHLER_TEXT: Record<string, string> = {
		'letzter-besitzer': 'Der letzte Besitzer kann weder zurückgestuft werden noch gehen. Mach erst jemand anderen zum Besitzer.',
		'letzte-leitung': 'Der Haushalt braucht jemanden, der ihn leitet — die letzte Leitung kann nicht gehen.',
		'keine-berechtigung': 'Dazu fehlt dir in diesem Haushalt die Berechtigung.',
		'unbekanntes-mitglied': 'Das gibt es in dieser Liste nicht mehr — bitte die Seite neu laden.',
		selbst: 'Dich selbst entfernst du über „Austreten“.',
		'name-ungueltig': 'Der Name darf nicht leer sein und höchstens 60 Zeichen haben.',
		'stichwort-ungueltig': 'Stichwort: 2 bis 20 Zeichen, nur a–z, 0–9 und Bindestrich; „privat“ ist reserviert.',
		'stichwort-vergeben': 'Dieses Stichwort hat schon ein anderer Haushalt.',
		gewechselt: 'Du hast inzwischen (in einem anderen Fenster) den Haushalt gewechselt — bitte die Seite neu laden.',
		'nicht-leer': 'Der Haushalt ist nicht leer — löschen geht nur ohne Bons, Töpfe, Produkte und weitere Mitglieder.'
	};

	function verlustText(v: { privateBons: number; privateToepfe: number } | null | undefined): string[] {
		if (!v || (v.privateBons === 0 && v.privateToepfe === 0)) return ['Dabei geht nichts Privates verloren.'];
		const was = [
			v.privateBons > 0 ? `${v.privateBons} private ${v.privateBons === 1 ? 'Bon' : 'Bons'} samt Fotos` : null,
			v.privateToepfe > 0 ? `${v.privateToepfe} private ${v.privateToepfe === 1 ? 'Budget' : 'Budgets'}` : null
		]
			.filter(Boolean)
			.join(' und ');
		return [`Dabei werden ${was} GELÖSCHT. Das lässt sich nicht rückgängig machen —`, 'auch nicht durch einen erneuten Beitritt.'];
	}

	/** Nennt beim Namen, was verloren geht (Befund R21). */
	function bestaetigeEntfernen(name: string, userId: string): boolean {
		const teile = [`${name} aus dem Haushalt entfernen?`, '', ...verlustText(data.vorschau?.[userId]), '', 'Die geteilten Bons bleiben erhalten.'];
		return confirm(teile.join('\n'));
	}

	function bestaetigeAustreten(): boolean {
		const teile = [`Aus „${data.household?.name ?? 'diesem Haushalt'}“ austreten?`, '', ...verlustText(data.meineVorschau), '', 'Die geteilten Bons bleiben beim Haushalt.'];
		return confirm(teile.join('\n'));
	}
</script>

<Seite
	titel={data.household?.name ?? 'Haushalt'}
	untertitel={data.nurHaushalte ? undefined : `${data.members.length} Mitglied(er)`}
	haushalt={data.haushalt}
	nutzer={data.user?.displayName ?? null}
>
	<Einstellungsleiste aktiv="haushalt" />

	{#if form && 'grund' in form && form.grund}
		<p class="mb-3 text-sm text-red-700">{FEHLER_TEXT[form.grund] ?? form.grund}</p>
	{/if}

	{#if !data.nurHaushalte}
		<ul class="divide-y rounded border">
			{#each data.members as m}
				{@const darfAendern = data.vergebbar.includes(m.rolle)}
				<li class="flex items-center justify-between gap-2 p-3">
					<span class="min-w-0">
						<span class="block truncate">{m.displayName}</span>
						<span class="block truncate text-xs text-gray-500">{m.email}</span>
						<span class="mt-0.5 block text-xs text-gray-500">{ROLLEN_TEXT[m.rolle] ?? m.rolle}</span>
					</span>
					<span class="flex shrink-0 items-center gap-2">
						<span class="text-sm tabular-nums">{anzahlBons(m.erfasst)}</span>
						{#if darfAendern}
							<form method="POST" action="?/rolle" use:enhance class="contents">
				<input type="hidden" name="haushalt" value={data.household?.id} />
								<input type="hidden" name="zielUserId" value={m.id} />
								<select
									name="rolle"
									value={m.rolle}
									onchange={(e) => e.currentTarget.form?.requestSubmit()}
									class="rounded border px-1 py-1 text-xs"
								>
									{#each data.vergebbar as r}
										<option value={r}>{ROLLEN_TEXT[r]}</option>
									{/each}
								</select>
							</form>
							{#if m.id !== data.ichId}
								<form
									method="POST"
									action="?/entfernen"
									use:enhance={({ cancel }) => {
										if (!bestaetigeEntfernen(m.displayName, m.id)) cancel();
									}}
								>
									<input type="hidden" name="haushalt" value={data.household?.id} />
									<input type="hidden" name="zielUserId" value={m.id} />
									<button class="rounded border px-2 py-1 text-xs text-red-700">Entfernen</button>
								</form>
							{/if}
						{/if}
					</span>
				</li>
			{/each}
		</ul>

		{#if data.vergebbar.length > 0}
			<section class="mt-6 rounded border p-3">
				<h2 class="mb-2 text-sm font-medium">Einladen</h2>
				<form method="POST" action="?/einladen" use:enhance class="flex items-center gap-2">
				<input type="hidden" name="haushalt" value={data.household?.id} />
					<select name="rolle" class="rounded border px-2 py-1 text-sm">
						{#each data.vergebbar as r}
							<option value={r} selected={r === 'mitglied'}>als {ROLLEN_TEXT[r]}</option>
						{/each}
					</select>
					<button class="rounded bg-black px-3 py-1.5 text-sm text-white">Link erzeugen</button>
				</form>

				{#if form && 'link' in form && form.link}
					<div class="mt-3 rounded border-2 border-black p-3">
						<p class="text-xs text-gray-500">
							Dieser Link ({ROLLEN_TEXT[form.eingeladenAls] ?? form.eingeladenAls}) wird jetzt <strong>einmalig</strong>
							angezeigt und ist danach nicht mehr rekonstruierbar — jetzt kopieren und weitergeben.
						</p>
						<input
							readonly
							value={form.link}
							class="mt-2 w-full rounded border bg-gray-50 px-2 py-1.5 font-mono text-xs"
							onclick={(e) => e.currentTarget.select()}
						/>
						<p class="mt-2 text-xs text-gray-500">
							gültig bis {new Date(form.laeuftAbAm).toLocaleString('de-DE')}
						</p>
					</div>
				{/if}
			</section>
		{/if}

		{#if data.darfEinstellen}
			<section class="mt-6 space-y-3 rounded border p-3">
				<h2 class="text-sm font-medium">Haushalt einstellen</h2>
				<form method="POST" action="?/umbenennen" use:enhance class="flex items-center gap-2">
				<input type="hidden" name="haushalt" value={data.household?.id} />
					<label class="text-sm" for="haushalt-name">Name</label>
					<input id="haushalt-name" name="name" value={data.household?.name ?? ''} maxlength="60" class="min-w-0 flex-1 rounded border px-2 py-1 text-sm" />
					<button class="rounded border px-3 py-1 text-sm">Speichern</button>
				</form>
				<form method="POST" action="?/stichwort" use:enhance class="flex items-center gap-2">
				<input type="hidden" name="haushalt" value={data.household?.id} />
					<label class="text-sm" for="haushalt-stichwort">Stichwort für den Bot</label>
					<input
						id="haushalt-stichwort"
						name="stichwort"
						value={data.household?.stichwort ?? ''}
						maxlength="20"
						placeholder="z. B. zuhause"
						class="w-36 rounded border px-2 py-1 font-mono text-sm"
					/>
					<button class="rounded border px-3 py-1 text-sm">Speichern</button>
				</form>
				<p class="text-xs text-gray-500">
					Steht das Stichwort in der Bildunterschrift, landet ein Foto an den Bot in diesem Haushalt.
					Leer lassen entfernt es.
				</p>
				{#if data.darfLoeschen}
					<form
						method="POST"
						action="?/loeschen"
						use:enhance={({ cancel }) => {
							if (!confirm(`„${data.household?.name}“ endgültig löschen?`)) cancel();
						}}
					>
						<input type="hidden" name="haushalt" value={data.household?.id} />
						<button class="rounded border px-3 py-1 text-sm text-red-700 disabled:opacity-40" disabled={!data.leer}>
							Haushalt löschen
						</button>
						{#if !data.leer}
							<span class="ml-2 text-xs text-gray-500">nur möglich, wenn er leer ist und du noch einen anderen Haushalt hast</span>
						{/if}
					</form>
				{/if}
			</section>
		{/if}

		{#if data.darfAutoBestaetigen}
			{@const autoAn = data.household?.autoBestaetigen ?? false}
			<section class="mt-6 space-y-2 rounded border p-3">
				<h2 class="text-sm font-medium">Saubere Bons automatisch bestätigen</h2>
				<p class="text-xs text-gray-500">Nur wenn alle Prüfungen bestehen und jede Kategorie gelernt ist.</p>
				<form method="POST" action="?/autoBestaetigen" use:enhance class="flex items-center gap-2">
					<input type="hidden" name="haushalt" value={data.household?.id} />
					<input type="hidden" name="an" value={autoAn ? '0' : '1'} />
					<span class="text-sm">{autoAn ? 'Eingeschaltet' : 'Ausgeschaltet'}</span>
					<button class="rounded border px-3 py-1 text-sm">{autoAn ? 'Ausschalten' : 'Einschalten'}</button>
				</form>
			</section>
		{/if}
	{/if}

	<section class="mt-6 rounded border p-3">
		<h2 class="mb-2 text-sm font-medium">Meine Haushalte</h2>
		<ul class="divide-y">
			{#each data.haushalte as h}
				<li class="flex items-center justify-between gap-2 py-2 text-sm">
					<span class="min-w-0">
						<span class="block truncate">{h.name}</span>
						<span class="block text-xs text-gray-500">
							{ROLLEN_TEXT[h.rolle] ?? h.rolle}{h.standard ? ' · Standard' : ''}
						</span>
					</span>
					{#if !h.standard}
						<form method="POST" action="/api/haushalt/standard">
							<input type="hidden" name="haushalt" value={h.householdId} />
							<button class="rounded border px-2 py-1 text-xs">Als Standard</button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
		<p class="mt-2 text-xs text-gray-500">Der Standardhaushalt gilt nach dem Anmelden und für den Bot ohne Stichwort.</p>
		<form
				method="POST"
				action="?/austreten"
				class="mt-3"
				use:enhance={({ cancel }) => {
					if (!bestaetigeAustreten()) cancel();
				}}
			>
				<input type="hidden" name="haushalt" value={data.household?.id} />
				<button class="rounded border px-3 py-1 text-sm text-red-700">Aus dem aktiven Haushalt austreten</button>
			</form>
	</section>

	<p class="mt-4 text-xs text-gray-500">
		Wer die App überhaupt öffnen darf, steht in Authentik in der Gruppe „Bon-App" —
		nicht hier. Neue Haushaltsmitglieder treten über einen Einladungslink bei.
	</p>

	<!-- Diese Seite ist faktisch die Einstellungs-Startseite: das Nutzerkürzel im
	     Kopf führt hierher. Damit ist es die Stelle, an der jemand nachsieht, welcher
	     Stand läuft — ohne dass die Nummer auf jeder anderen Seite mitläuft. -->
	<p class="mt-6 border-t pt-3 text-xs text-gray-400">Bon-App {data.version}</p>
</Seite>
