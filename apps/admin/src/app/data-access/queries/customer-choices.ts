import { computed, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { debounceTime, Subject } from 'rxjs';

import { injectAdminCustomersQuery } from './admin-customers.queries';

/** A customer as a picker offers them: the name, else the e-mail, else the id. */
export interface CustomerChoice {
	label: string;
	value: string;
}

/**
 * The customers a picker offers, searched on the server, since a page of the directory is never all of it: what is typed
 * is looked for a moment after the last key, and an empty box shows the first hundred. The customer chosen stays among
 * the choices whatever is looked for, so the picker goes on showing their name.
 */
export function injectCustomerChoices(chosen: () => string | null) {
	const typed = new Subject<string>();
	const looked = signal('');
	typed.pipe(debounceTime(300), takeUntilDestroyed()).subscribe((text) => looked.set(text.trim()));

	const customers = injectAdminCustomersQuery(() => ({
		page: 1,
		pageSize: 100,
		...(looked() ? { q: looked() } : {}),
	}));
	/** What the last answer held: the list stays in place while the next one is on its way. */
	const found = linkedSignal<CustomerChoice[] | undefined, CustomerChoice[]>({
		source: () =>
			customers.data()?.items.map((customer) => ({
				label: customer.displayName ?? customer.email ?? customer.id,
				value: customer.id,
			})),
		computation: (now, before) => now ?? before?.value ?? [],
	});
	const pick = linkedSignal<{ id: string | null; rows: CustomerChoice[] }, CustomerChoice | null>({
		source: () => ({ id: chosen(), rows: found() }),
		computation: ({ id, rows }, before) =>
			rows.find((row) => row.value === id) ?? (before?.value?.value === id ? before.value : null),
	});
	const choices = computed(() => {
		const kept = pick();
		return kept && !found().some((row) => row.value === kept.value) ? [kept, ...found()] : found();
	});
	return { choices, search: (text: string) => typed.next(text) };
}
