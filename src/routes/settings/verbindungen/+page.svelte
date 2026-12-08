<script lang="ts">
	import Seite from '$lib/client/geruest/Seite.svelte';
	import Einstellungsleiste from '$lib/client/geruest/Einstellungsleiste.svelte';
	import { enhance } from '$app/forms';

	let { data, form } = $props();

	const FEHLER_TEXT: Record<string, string> = {
		unbekannt: 'Zu diesem Stichwort gibt es keinen Haushalt. Ein Haushalt ohne Stichwort lässt sich nicht anfragen — dort erst eins setzen.',
		eigener: 'Das ist das Stichwort deines eigenen Haushalts.',
		schon: 'Mit diesem Haushalt seid ihr schon verbunden, oder eine Anfrage läuft.',
		'keine-berechtigung': 'Verbindungen verwalten nur Besitzer und Verwalter.',
		'unbekannt-verbindung': 'Diese Verbindung gibt es nicht mehr — bitte die Seite neu laden.',
		gewechselt: 'Du hast inzwischen (in einem anderen Fenster) den Haushalt gewechselt — bitte die Seite neu laden.',
		eingabe: 'Bitte die Eingaben prüfen.'
	};

	const EINGANG_TEXT = { direkt: 'direkt übernehmen', fragen: 'jedes Mal fragen' } as const;

	function bestaetigeTrennen(name: string, id: string): boolean {
		const offen = data.offen[id] ?? 0;
		const teile = [
			`Verbindung mit „${name}“ trennen?`,
			'',
			offen > 0
				? `${offen} noch offene ${offen === 1 ? 'Sendung wird' : 'Sendungen werden'} zurückgezogen und zählen wieder beim Absender.`
				: 'Es liegen keine offenen Sendungen zwischen euch.',
			'Schon angenommene Bons bleiben, vorgemerkte Positionen fallen weg.'
		];
		return confirm(teile.join('\n'));
	}
</script>

<Seite titel="Verbindungen" untertitel="Mit anderen Haushalten Positionen teilen" haushalt={data.haushalt} nutzer={data.user?.displayName ?? null}>
	<Einstellungsleiste aktiv="verbindungen" />

	{#if form && 'grund' in form && form.grund}
		<p class="mb-3 text-sm text-red-700">{FEHLER_TEXT[form.grund as string] ?? form.grund}</p>
	{/if}
	{#if form && 'angefragt' in form}
		<p class="mb-3 text-sm text-green-800">Anfrage geschickt. Sie gilt, sobald der andere Haushalt annimmt.</p>
	{/if}

	{#if data.verbindungen.length > 0}
		<ul class="divide-y rounded border">
			{#each data.verbindungen as v (v.id)}
				<li class="space-y-2 p-3">
					<p class="flex flex-wrap items-baseline justify-between gap-2">
						<span class="font-semibold">{v.anderer.name}</span>
						<span class="text-xs text-gray-500">
							{#if v.status === 'verbunden'}verbunden{:else if v.richtung === 'eingehend'}fragt an{:else}angefragt, wartet{/if}
						</span>
					</p>

					{#if v.status === 'angefragt' && v.richtung === 'eingehend'}
						<form method="POST" action="?/annehmen" use:enhance class="flex flex-wrap items-center gap-2 text-sm">
							<input type="hidden" name="haushalt" value={data.haushaltId} />
							<input type="hidden" name="verbindungId" value={v.id} />
							<label class="flex items-center gap-1">
								Was sie schicken:
								<select name="eingang" class="rounded border px-1 py-1 text-xs">
									<option value="direkt">{EINGANG_TEXT.direkt}</option>
									<option value="fragen">{EINGANG_TEXT.fragen}</option>
								</select>
							</label>
							<label class="flex items-center gap-1"><input type="checkbox" name="preise" value="ja" /> Preise für Hinweise teilen</label>
							<button class="rounded bg-black px-3 py-1.5 text-white">Annehmen</button>
						</form>
						<form method="POST" action="?/ablehnen" use:enhance>
							<input type="hidden" name="haushalt" value={data.haushaltId} />
							<input type="hidden" name="verbindungId" value={v.id} />
							<button class="rounded border px-2 py-1 text-xs text-red-700">Ablehnen</button>
						</form>
					{:else if v.status === 'angefragt'}
						<form method="POST" action="?/ablehnen" use:enhance>
							<input type="hidden" name="haushalt" value={data.haushaltId} />
							<input type="hidden" name="verbindungId" value={v.id} />
							<button class="rounded border px-2 py-1 text-xs">Anfrage zurückziehen</button>
						</form>
					{:else}
						<form method="POST" action="?/einstellen" use:enhance class="flex flex-wrap items-center gap-2 text-sm">
							<input type="hidden" name="haushalt" value={data.haushaltId} />
							<input type="hidden" name="verbindungId" value={v.id} />
							<label class="flex items-center gap-1">
								Was sie schicken:
								<select name="eingang" value={v.meinEingang} class="rounded border px-1 py-1 text-xs">
									<option value="direkt">{EINGANG_TEXT.direkt}</option>
									<option value="fragen">{EINGANG_TEXT.fragen}</option>
								</select>
							</label>
							<label class="flex items-center gap-1">
								<input type="checkbox" name="preise" value="ja" checked={v.meinePreiseTeilen} /> Preise für Hinweise teilen
							</label>
							<button class="rounded border px-2 py-1 text-xs">Speichern</button>
						</form>
						<form
							method="POST"
							action="?/trennen"
							use:enhance={({ cancel }) => {
								if (!bestaetigeTrennen(v.anderer.name, v.id)) cancel();
							}}
						>
							<input type="hidden" name="haushalt" value={data.haushaltId} />
							<input type="hidden" name="verbindungId" value={v.id} />
							<button class="rounded border px-2 py-1 text-xs text-red-700">Trennen</button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-gray-500">Dieser Haushalt ist noch mit keinem anderen verbunden.</p>
	{/if}

	<section class="mt-6 rounded border p-3">
		<h2 class="mb-2 text-sm font-medium">Haushalt anfragen</h2>
		<p class="mb-2 text-xs text-gray-500">Das Stichwort des anderen Haushalts steht dort in den Haushalt-Einstellungen.</p>
		<form method="POST" action="?/anfragen" use:enhance class="flex flex-wrap items-center gap-2 text-sm">
			<input type="hidden" name="haushalt" value={data.haushaltId} />
			<input name="stichwort" required placeholder="Stichwort" autocomplete="off" class="rounded border px-2 py-1" />
			<label class="flex items-center gap-1">
				Was sie schicken:
				<select name="eingang" class="rounded border px-1 py-1 text-xs">
					<option value="direkt">{EINGANG_TEXT.direkt}</option>
					<option value="fragen">{EINGANG_TEXT.fragen}</option>
				</select>
			</label>
			<label class="flex items-center gap-1"><input type="checkbox" name="preise" value="ja" /> Preise für Hinweise teilen</label>
			<button class="rounded bg-black px-3 py-1.5 text-white">Anfragen</button>
		</form>
	</section>
</Seite>
