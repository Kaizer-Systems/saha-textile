import type { WaitingMessage, WaitingMessageRepository } from '@saha-textile/core-domain';

import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';

/** The messages that follow a change, kept in memory: what one API copy and one database do, for tests without one. */
export function waitingMessagesInMemory() {
	const rows = new Map<string, WaitingMessage & { heldUntil: number; stops: number }>();
	const repository: WaitingMessageRepository = {
		add: async (message, { holdMs }) =>
			void rows.set(message.id, { ...message, heldUntil: Date.now() + holdMs, stops: 0 }),
		claimNext: async (kinds, holdMs) => {
			const now = Date.now();
			const row = [...rows.values()].find((one) => kinds.includes(one.kind) && one.heldUntil <= now);
			if (row) row.heldUntil = now + holdMs;
			return row ?? null;
		},
		putOff: async (id, ms) => {
			const row = rows.get(id);
			if (row) row.heldUntil = Date.now() + ms;
		},
		couldNot: async (id) => {
			const row = rows.get(id);
			if (row) row.stops += 1;
			return row?.stops ?? 0;
		},
		remove: async (id) => void rows.delete(id),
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

/** A round nobody stops. */
export const wholeRound = { signal: new AbortController().signal };
