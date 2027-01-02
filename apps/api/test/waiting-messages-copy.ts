import type { WaitingMessage, WaitingMessageRepository } from '@saha-textile/core-domain';

import { expect } from 'vitest';

import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';

/** The messages that follow a change, kept in memory: what one API copy and one database do, for tests without one. */
export function waitingMessagesInMemory() {
	type Row = WaitingMessage & { heldUntil: number; stops: number; seen?: boolean; stuck?: string };
	const rows = new Map<string, Row>();
	/** The row, while it stands for this request. */
	const rowOf = (id: string, request?: string) => {
		const row = rows.get(id);
		return !request || row?.request === request ? row : undefined;
	};
	const until = (row: Row | undefined, ms: number, more: Partial<Row> = {}) =>
		void (row && Object.assign(row, { heldUntil: Date.now() + ms, ...more }));
	const repository: WaitingMessageRepository = {
		add: async (message, { holdMs }) =>
			void rows.set(message.id, { ...message, heldUntil: Date.now() + holdMs, stops: 0 }),
		claimNext: async (kinds, holdMs, { seen } = { seen: false }) => {
			const now = Date.now();
			const row = [...rows.values()].find(
				(one) => kinds.includes(one.kind) && !!one.seen === seen && one.heldUntil <= now,
			);
			until(row, holdMs);
			return row ?? null;
		},
		putOff: async (id, ms, request) => until(rowOf(id, request), ms),
		couldNot: async (id, request) => {
			const row = rowOf(id, request);
			if (row) row.stops += 1;
			return row?.stops ?? 0;
		},
		lookAgain: async ({ id, request }, ms) => until(rowOf(id, request), ms, { seen: true }),
		stuck: async ({ id, request }, reason, ms) => until(rowOf(id, request), ms, { seen: true, stuck: reason }),
		remove: async (id, request) => void (rowOf(id, request) && rows.delete(id)),
		stillWaiting: async (ids) => ids.filter((id) => rows.has(id)),
	};
	return { rows, repository, service: new WaitingMessages(repository) };
}

/** The image worker's jobs that follow a save, over a test's own queue and photos, with the rows that wait. */
export function mediaJobsInMemory(queue: unknown, assets: unknown) {
	const waiting = waitingMessagesInMemory();
	return { waiting, service: new WaitingMediaJobs(waiting.service, queue as never, assets as never) };
}

/** The warnings of a changed email or mobile over a test's own stores, with the messages that wait. */
export function contactNoticesInMemory(stores: {
	notifications: unknown;
	customers: unknown;
	pending?: unknown;
	audit?: unknown;
}) {
	const { notifications, customers, pending = {}, audit = {} } = stores;
	const waiting = waitingMessagesInMemory();
	const notices = new ContactChangeNotices(
		waiting.service,
		notifications as never,
		customers as never,
		pending as never,
		audit as never,
	);
	return { waiting, notices };
}

/** A job as the worker is given it: it names the row it takes off once the work is done. */
export const withItsRow = (job: object): object => ({
	...job,
	waits: { id: expect.stringMatching(/^media_job:/) as string, request: expect.any(String) as string },
});

/** A round nobody stops. */
export const wholeRound = { signal: new AbortController().signal };
