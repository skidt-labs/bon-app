<script lang="ts">
	/**
	 * R2a: „für“ einer Artikelzeile — bei uns oder ein verbundener Haushalt (Entwurf
	 * 2026-12-07-haushalte-r2a, „Zuordnen“). Vorgemerkt bis zum Bestaetigen; ein bestaetigter Bon
	 * schickt beim Speichern sofort.
	 */
	let {
		wert = $bindable(),
		optionen,
		label,
		klasse = ''
	}: {
		wert: string | null | undefined;
		optionen: { id: string; name: string }[];
		label: string;
		klasse?: string;
	} = $props();
</script>

<select
	value={wert ?? ''}
	onchange={(e) => (wert = e.currentTarget.value === '' ? null : e.currentTarget.value)}
	class="max-w-40 rounded-lg border border-linie bg-papier px-1.5 py-0.5 {klasse}"
	class:font-bold={!!wert}
	class:text-tuerkis-dunkel={!!wert}
	aria-label={label}
>
	<option value="">für uns</option>
	{#each optionen as o (o.id)}<option value={o.id}>für {o.name}</option>{/each}
</select>
