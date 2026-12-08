<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { eingangsZeile } from '$lib/bons/eingang';
	import { mitWartezustand } from '$lib/client/warten';
	import type { Eingang } from '$lib/server/zuordnung/eingangsliste';
	import { eingangEntscheiden, type Entscheidung } from './eingang';

	/**
	 * R2a (Entwurf „Eingang“): ein Ziel-Bon im Posteingang. Offen mit Annehmen/Ablehnen (nur wer
	 * entscheiden darf; Ablehnen fragt einmal nach), bestaetigt als „neu“, bis ihn jemand oeffnet.
	 */
	let { eingang, darfEntscheiden }: { eingang: Eingang; darfEntscheiden: boolean } = $props();

	let laeuft = $state(false);
	let nachfrage = $state(false);
	let meldung = $state('');

	async function entscheiden(e: Entscheidung) {
		if (e === 'ablehnen' && !nachfrage) {
			nachfrage = true;
			return;
		}
		await mitWartezustand(
			(an) => (laeuft = an),
			async () => {
				meldung = '';
				const r = await eingangEntscheiden(eingang.zuordnungId, e);
				nachfrage = false;
				if (!r.ok) meldung = r.meldung;
				// Auch nach einem Fehler neu laden: meist hat jemand anderes schon entschieden.
				await invalidateAll();
			}
		);
	}
</script>

<article class="rounded-2xl bg-papier px-4 py-3.5 shadow-[inset_4px_0_0_var(--color-bernstein)]">
	<a href="/receipts/{eingang.zielReceiptId}" class="block">
		<p class="text-sm font-semibold">{eingangsZeile(eingang)}</p>
		<p class="mt-0.5 text-[13px] text-gedaempft">
			{#if eingang.offen}
				Wartet auf Annahme{darfEntscheiden ? '' : ' durch Besitzer oder Verwalter'} · kein Foto
			{:else}
				Neu, schon übernommen · kein Foto
			{/if}
		</p>
	</a>
	{#if eingang.offen && darfEntscheiden}
		<div class="mt-2.5 flex flex-wrap items-center gap-3">
			<button
				type="button"
				class="min-h-11 rounded-xl bg-tuerkis px-4 text-[14px] font-extrabold text-white disabled:opacity-60"
				disabled={laeuft}
				onclick={() => entscheiden('annehmen')}>Annehmen</button
			>
			<button type="button" class="min-h-11 px-2 text-[14px] font-bold text-rot-dunkel disabled:opacity-60" disabled={laeuft} onclick={() => entscheiden('ablehnen')}>
				{nachfrage ? 'Wirklich ablehnen?' : 'Ablehnen'}
			</button>
			{#if nachfrage}
				<button type="button" class="min-h-11 px-2 text-[14px] font-bold text-gedaempft" disabled={laeuft} onclick={() => (nachfrage = false)}>Abbrechen</button>
				<p class="w-full text-[13px] font-semibold text-gedaempft">Der Bon verschwindet hier, die Positionen zählen wieder beim anderen Haushalt.</p>
			{/if}
		</div>
	{/if}
	{#if meldung}<p role="status" class="mt-2 text-sm text-rot-dunkel">{meldung}</p>{/if}
</article>
