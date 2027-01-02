import { computed, inject, linkedSignal, type WritableSignal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { DateRulesGateway } from './date-rules.gateway';

import type { DateFieldId } from '@saha-textile/contracts';

/** From and until of a report, as its two boxes hold them. */
export interface OpeningRange {
	from: string;
	to: string;
}

/**
 * The days (or months) a report opens on before anybody picks one: what the page `offers` for India's today by the API's
 * clock, kept within the ones its boxes can pick, so books that began inside the year open on their first day. Empty
 * until the limits are read, and when they can't be: the boxes take a pick then. A day already there stays.
 */
export function injectOpeningRange(
	field: DateFieldId,
	offers: (today: string) => OpeningRange | null,
): Record<keyof OpeningRange, WritableSignal<string>> {
	const dates = inject(DateRulesGateway);
	const limits = injectQuery(() => ({
		queryKey: ['date-rules', 'opening-range', field],
		queryFn: () => firstValueFrom(dates.bounds({ field })),
	}));
	const offered = computed((): OpeningRange => {
		const view = limits.data();
		const range = view && offers(view.today);
		if (!range) return { from: '', to: '' };
		const [first, last] = [view.first?.on ?? range.from, view.last?.on ?? range.to];
		return { from: range.from < first ? first : range.from, to: range.to > last ? last : range.to };
	});
	const end = (which: keyof OpeningRange) =>
		linkedSignal<string, string>({
			source: () => offered()[which],
			computation: (day, before) => before?.value || day,
		});
	return { from: end('from'), to: end('to') };
}
