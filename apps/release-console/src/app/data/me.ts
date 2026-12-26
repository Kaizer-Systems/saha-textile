import { computed, inject } from '@angular/core';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from './console-api';
import { ConsoleSession } from './session';

/** The signed-in person: who they are, and the ways their account opens. */
export function injectMe() {
	const api = inject(ConsoleApi);
	const session = inject(ConsoleSession);
	const queries = inject(QueryClient);
	const query = injectQuery(() => ({
		queryKey: ['me'],
		queryFn: () => api.lockStatus(),
		enabled: !!session.token(),
	}));
	return {
		query,
		person: computed(() => query.data()?.account ?? null),
		/** Their name, picture or ways in changed: every place that shows them reads again. */
		changed: () =>
			Promise.all(
				['me', 'accounts', 'audit', 'lock-status'].map((key) => queries.invalidateQueries({ queryKey: [key] })),
			),
	};
}
