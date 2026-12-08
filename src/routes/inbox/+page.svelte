<script lang="ts">
	import Seite from '$lib/client/geruest/Seite.svelte';
	import BonListe from '$lib/client/bons/BonListe.svelte';
	import Filterleiste from '$lib/client/bons/Filterleiste.svelte';
	import EingangsKarte from '$lib/client/eingang/EingangsKarte.svelte';

	let { data } = $props();

	const untertitel = $derived.by(() => {
		const z = data.zaehler;
		const teile = [
			`${z.brauchtDich} ${z.brauchtDich === 1 ? 'wartet' : 'warten'} auf dich`,
			z.wirdGelesen ? `${z.wirdGelesen} ${z.wirdGelesen === 1 ? 'wird' : 'werden'} gerade gelesen` : null,
			z.fehlgeschlagen ? `${z.fehlgeschlagen} fehlgeschlagen` : null,
			z.eingang ? `${z.eingang} von anderen Haushalten` : null,
			z.anfragen ? `${z.anfragen} ${z.anfragen === 1 ? 'Verbindungsanfrage' : 'Verbindungsanfragen'}` : null
		];
		return teile.filter(Boolean).join(' · ');
	});
</script>

<Seite titel="Posteingang" {untertitel} haushalt={data.haushalt} nutzer={data.user?.displayName ?? null}>
	{#snippet aktion()}
		<a href="/scan" class="hidden rounded-xl bg-tuerkis px-4 py-2.5 text-sm font-extrabold text-white lg:inline-block">Bon hochladen</a>
	{/snippet}
	{#if data.zaehler.anfragen > 0}
		<!-- R2a: eine Verbindungsanfrage zaehlt an der Zahl am Posteingang — hier steht, wohin damit. -->
		<a href="/settings/verbindungen" class="mb-4 block rounded-2xl bg-papier px-4 py-3.5 text-sm font-semibold shadow-[inset_4px_0_0_var(--color-bernstein)]">
			{data.zaehler.anfragen === 1 ? 'Ein Haushalt möchte sich mit euch verbinden' : `${data.zaehler.anfragen} Haushalte möchten sich mit euch verbinden`}
			<span class="font-bold text-tuerkis-dunkel"> · Ansehen ›</span>
		</a>
	{/if}
	{#if data.eingang.length > 0}
		<!-- R2a: oben, vor der eigenen Liste — offene Eingaenge und neu Uebernommenes. -->
		<section aria-labelledby="eingang-titel" class="mb-4 space-y-2">
			<h2 id="eingang-titel" class="px-1 text-[11px] font-bold tracking-[0.08em] text-leise uppercase">Von anderen Haushalten</h2>
			{#each data.eingang as e (e.zuordnungId)}
				<EingangsKarte eingang={e} darfEntscheiden={data.darfEntscheiden} />
			{/each}
		</section>
	{/if}
	<Filterleiste filter={data.filter} zaehler={data.zaehler} mitMonat={false} hinweise={data.hinweise} />
	<BonListe
		bons={data.bons}
		leerText={data.filter.status === 'brauchtDich' ? 'Nichts wartet auf dich.' : 'Keine Bons mit diesem Filter.'}
	/>
</Seite>
