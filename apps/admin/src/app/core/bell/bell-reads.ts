import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable } from '@angular/core';

import { daysBetween, istDay, todayInIndia } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import type { BellLine, BellRead, FileImportView } from '@saha-textile/contracts';

export const BELL_KEYS = { read: ['bell', 'read'] as const };

/** The days between two reminders of a deleted language's text (`LANGUAGE_REMINDER_DAYS`); each one is news again. */
const REMINDER_DAYS = 30;

/** What each line of the bell is about and the number it says, as the server remembers it once it is read. */
export const bellLine = {
	stock: (line: { id: string; count: number | null }): BellLine => ({
		line: `stock-${line.id}`,
		count: line.count ?? 1,
	}),
	/** A file that is brought in says something new with each state, once its rows are answered, and when room runs out. */
	import: ({ id, run, open, waiting }: Pick<FileImportView, 'id' | 'run' | 'open' | 'waiting'>): BellLine => {
		const waits = waiting?.for === 'room' ? '-room' : open ? '-open' : '';
		return { line: `import-${id}-${run}${waits}`, count: 1 };
	},
	/** A draft sent for review again is a new line. */
	review: (review: { layoutId: string; at: string }): BellLine => ({
		line: `page-review-${review.layoutId}-${Date.parse(review.at)}`,
		count: 1,
	}),
	check: (check: { layoutId: string; problems: number }): BellLine => ({
		line: `page-check-${check.layoutId}`,
		count: check.problems,
	}),
	language: (reminder: { code: string; deletedAt: string }): BellLine => ({
		line: `language-${reminder.code}`,
		count: Math.floor(daysBetween(istDay(reminder.deletedAt), todayInIndia()) / REMINDER_DAYS),
	}),
	note: (notification: { id: string }): BellLine => ({ line: `note-${notification.id}`, count: 1 }),
};

/** As many lines as the server keeps for one person. */
const AT_ONCE = 200;

/**
 * What the signed-in person read in the bell, kept on the server with the number each line said then: a line is read
 * until it says a higher number. Opening a line reads it; "Mark all as read" reads every one.
 */
@Injectable({ providedIn: 'root' })
export class BellReads {
	private readonly http = inject(HttpClient);
	private readonly queries = inject(QueryClient);
	private readonly url = `${runtimeConfig.apiUrl}/admin/bell/read`;
	private readonly query = injectQuery(() => ({
		queryKey: BELL_KEYS.read,
		queryFn: () => firstValueFrom(this.http.get<BellRead>(this.url)),
		refetchInterval: 120_000,
	}));

	/** False until the server answered once (or could not), so no count shows that the answer takes away again. */
	readonly ready = computed(() => !this.query.isPending());
	/** The lines read, each with the number it said then. */
	readonly counts = computed(() => new Map((this.query.data()?.lines ?? []).map(({ line, count }) => [line, count])));

	isRead({ line, count }: BellLine): boolean {
		const read = this.counts().get(line);
		return read !== undefined && count <= read;
	}

	async mark(lines: readonly BellLine[]): Promise<void> {
		if (!lines.length) return;
		const body = { lines: lines.slice(0, AT_ONCE) };
		// A refusal is said by the error interceptor, and the lines stay unread.
		const answer = await firstValueFrom(this.http.post<BellRead>(this.url, body)).catch(() => null);
		if (answer) this.queries.setQueryData(BELL_KEYS.read, answer);
	}
}
