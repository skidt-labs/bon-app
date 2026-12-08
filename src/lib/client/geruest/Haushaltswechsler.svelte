<script lang="ts">
	/**
	 * Haushaltswechsler (0.16.0, Entwurf 2026-12-04-haushalte): erscheint nur bei mehr als
	 * einem Haushalt. Ein Formular-POST auf /api/haushalt/wechseln — der Server stellt die
	 * Sitzung um und laedt die Startseite (ein offener Bon gehoert zum alten Haushalt).
	 * Mit JavaScript sendet die Auswahl sofort, ohne steht ein Knopf daneben.
	 */
	let {
		haushalte,
		haushaltId,
		klasse = ''
	}: { haushalte: { id: string; name: string }[]; haushaltId: string | null; klasse?: string } = $props();
</script>

<form method="POST" action="/api/haushalt/wechseln" class="flex min-w-0 items-center gap-1.5 {klasse}">
	<label class="sr-only" for="haushaltswechsler-{haushaltId}">Haushalt wechseln</label>
	<select
		id="haushaltswechsler-{haushaltId}"
		name="haushalt"
		value={haushaltId}
		onchange={(e) => e.currentTarget.form?.requestSubmit()}
		class="max-w-full min-w-0 truncate rounded-md border border-linie bg-papier py-0.5 pr-6 pl-1.5 text-[11px] font-bold tracking-[0.04em] text-leise uppercase"
	>
		{#each haushalte as h (h.id)}
			<option value={h.id}>{h.name}</option>
		{/each}
	</select>
	<noscript><button class="rounded-md border border-linie px-1.5 py-0.5 text-[11px] font-bold">Wechseln</button></noscript>
</form>
