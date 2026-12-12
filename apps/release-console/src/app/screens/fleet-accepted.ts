import { computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { type AcceptedWarning, acceptedByServer, acceptedTitle, dayMonth, list } from './layout-model';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

import type { FleetEvent } from './fleet-figures';

/** How often Fleet and the Live map read the saved layout's acceptances again. */
export const ACCEPTED_EVERY_MS = 60_000;

/**
 * Part B of the round-7 brief: a warning accepted in writing stays in sight. Fleet and the Live map read the
 * environment's saved layout (the same answer Run › Layout reads) and LA's `acceptedByServer`: each server's accepted
 * warnings while the layout still breaks the guideline. With none, or no layout to read, nothing shows.
 */
export function injectAccepted(environment: () => string | null) {
	const api = inject(ConsoleApi);
	const ctx = inject(ConsoleContext);
	const read = injectQuery(() => ({
		queryKey: ['layout', ctx.projectId(), ctx.repoId(), environment()],
		queryFn: () => api.layout(ctx.projectId() as string, ctx.repoId() as string, environment() as string),
		enabled: !!ctx.projectId() && !!ctx.repoId() && environment() !== null,
		refetchInterval: ACCEPTED_EVERY_MS,
	}));
	/** Each server's accepted warnings, by its name. */
	const byServer = computed(() => {
		const a = read.data();
		return acceptedByServer(a?.state === 'ok' ? a.data : null);
	});
	/** One server's accepted warnings (none when it has none). */
	const of = (server: string): AcceptedWarning[] => byServer().get(server) ?? [];
	/** Every accepted warning once, whatever servers it is drawn on. */
	const all = computed(() => {
		const seen = new Map<string, AcceptedWarning>();
		for (const list of byServer().values())
			for (const a of list) if (!seen.has(`${a.check}\n${a.warning}`)) seen.set(`${a.check}\n${a.warning}`, a);
		return [...seen.values()];
	});
	return { byServer, of, all };
}

/** The pill's hover (B-D2): which warning and when, each one on its own line. */
export const acceptedHover = (list: AcceptedWarning[]): string => list.map(acceptedTitle).join('\n');

/**
 * The Events line (B-D2): "accepted in writing: no attached volume for mongo, redis and search", on the day it was
 * accepted ("7 Dec", in place of the time), with an amber dot.
 */
export function acceptedEvent(a: AcceptedWarning): FleetEvent {
	const what = a.check === 'data-volume' ? `no attached volume for ${list(a.parts)}` : a.what;
	return { at: `${a.date}T00:00:00.000Z`, tone: 'a', text: `accepted in writing: ${what}`, day: dayMonth(a.date) };
}
