<script lang="ts">
	import Seite from '$lib/client/geruest/Seite.svelte';
	import { enhance } from '$app/forms';

	let { data, form } = $props();

	const ROLLEN_TEXT: Record<string, string> = {
		besitzer: 'Besitzer',
		verwalter: 'Verwalter',
		mitglied: 'Mitglied',
		bon_scanner: 'Bon-Scanner'
	};

	const FEHLER_TEXT: Record<string, string> = {
		abgelaufen: 'Diese Einladung ist abgelaufen — bitte um einen neuen Link.',
		verbraucht: 'Diese Einladung wurde bereits eingelöst.',
		'schon-mitglied': 'Du bist schon Mitglied in diesem Haushalt.'
	};
</script>

<Seite
	titel="Haushalt beitreten"
	haushalt={data.haushalt}
	nutzer={data.user?.displayName ?? null}
>
	<div class="rounded border p-4">
		<p class="text-sm">
			Du wurdest eingeladen, <strong>„{data.haushaltsname}"</strong> als
			<strong>{ROLLEN_TEXT[data.rolle] ?? data.rolle}</strong> beizutreten.
		</p>
		<p class="mt-2 text-xs text-gray-500">
			Deine bisherigen Haushalte bleiben. Oben in der App wechselst du zwischen ihnen.
		</p>

		{#if form?.ergebnis}
			<p class="mt-3 text-sm text-red-700">{FEHLER_TEXT[form.ergebnis] ?? 'Das hat nicht geklappt.'}</p>
		{/if}

		<form method="POST" use:enhance class="mt-4">
			<button class="rounded bg-black px-4 py-2 text-sm text-white">Beitreten</button>
		</form>
	</div>
</Seite>
