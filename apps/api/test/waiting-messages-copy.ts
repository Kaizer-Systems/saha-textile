import type { WaitingMessage, WaitingMessageRepository } from '@saha-textile/core-domain';

import { expect } from 'vitest';

import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';

/** The messages that follow a change, kept in memory: what one API copy and one database do, for tests without one. */
export function waitingMessagesInMemory() {
	type Row = WaitingMessage & { sendBy?: number; heldUntil: number; stops: number; seen?: boolean; stuck?: string };
	const rows = new Map<string, Row>();
	/** The row, while it stands for this request. */
	const rowOf = (id: string, request?: string) => {
		const row = rows.get(id);
		return !request || row?.request === request ? row : undefined;
	};
	/** A row without an end may always go. */
	const mayStillGo = ({ sendBy = Infinity }: Row) => sendBy > Date.now();
	const until = (row: Row | undefined, ms: number, more: Partial<Row> = {}) =>
		void (row && Object.assign(row, { heldUntil: Date.now() + ms, ...more }));
	const repository: WaitingMessageRepository = {
		add: async (message, { sendWithinMs, holdMs }) => {
			const now = Date.now();
			const end = sendWithinMs === null ? {} : { sendBy: now + sendWithinMs };
			rows.set(message.id, { ...message, ...end, heldUntil: now + holdMs, stops: 0 });
		},
		claimNext: async (kinds, holdMs, { seen } = { seen: false }) => {
			const now = Date.now();
			const row = [...rows.values()].find(
				(one) => kinds.includes(one.kind) && !!one.seen === seen && one.heldUntil <= now && mayStillGo(one),
			);
			until(row, holdMs);
			return row ?? null;
		},
		putOff: async (id, ms, { sendWithinMs, request } = {}) => {
			const row = rowOf(id, request);
			until(row, ms, row && sendWithinMs ? { sendBy: Math.max(row.sendBy ?? 0, Date.now() + sendWithinMs) } : {});
		},
		couldNot: async (id, request) => {
			const row = rowOf(id, request);
			if (row) row.stops += 1;
			return row?.stops ?? 0;
		},
		lookAgain: async ({ id, request }, ms) => until(rowOf(id, request), ms, { seen: true }),
		stuck: async ({ id, request }, reason, ms) => until(rowOf(id, request), ms, { seen: true, stuck: reason }),
		stuckWork: async () => [],
		stuckMessages: async (kind, limit) =>
			[...rows.values()]
				.filter((row) => row.kind === kind && row.stuck && mayStillGo(row))
				.slice(0, limit)
				.map(({ id, recordId, about }) => ({
					message: { id, kind, recordId, about },
					since: '2027-01-02T06:00:00.000Z',
				})),
		remove: async (id, request) => void (rowOf(id, request) && rows.delete(id)),
		stillWaiting: async (ids) => ids.filter((id) => rows.has(id) && mayStillGo(rows.get(id) as Row)),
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
	const { notifications, customers, pending = {}, audit = { findById: async () => null } } = stores;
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
