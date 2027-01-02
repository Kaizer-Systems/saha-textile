import { computed, inject, signal, type Signal } from '@angular/core';

import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';

/**
 * Revision 10, H7: the section beside "Customer deducted TDS", on a receipt and on a set-off. The sections are those of
 * the TDS sections rule set on the receipt's own day, and the one picked is held by its entry's key: the key is the same
 * in both Acts, so another day shows the same section under its number of that day. One that isn't in force then gives
 * way to the first. While another day's sections are read the last ones stay on the screen, and nothing is saved under
 * them.
 */
export function customerTds(day: Signal<string>) {
	const gateway = inject(TdsGateway);
	const read = injectQuery(() => {
		const on = day();
		return {
			queryKey: TDS_KEYS.fromUs(on),
			queryFn: () => firstValueFrom(gateway.fromUs(on)),
			enabled: !!on,
			placeholderData: keepPreviousData,
		};
	});
	const picked = signal('');
	const sections = computed(() => read.data() ?? []);
	const section = computed(() => sections().find(({ key }) => key === picked()) ?? sections()[0]);
	return {
		sections,
		/** The key of the section shown; empty until the sections are read. */
		key: computed(() => section()?.key ?? ''),
		pick: (key: string) => picked.set(key),
		/** The section as it is saved, by its number and its key; null while that day's sections are not read. */
		saved: computed(() => {
			const shown = section();
			return shown && !read.isPlaceholderData() ? { section: shown.code, key: shown.key } : null;
		}),
	};
}
