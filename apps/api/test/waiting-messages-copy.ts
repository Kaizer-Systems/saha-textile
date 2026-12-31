import type { WaitingMessage, WaitingMessageRepository } from '@saha-textile/core-domain';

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
	};
	return { rows, repository, service: new WaitingMessages(repository) };
}

/** A round nobody stops. */
export const wholeRound = { signal: new AbortController().signal };
