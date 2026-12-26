import type { PendingAccountMessage, PendingAccountMessageRepository } from '@saha-textile/core-domain';

/** The messages still to send, kept in memory: what one API copy and one database do, for tests without a database. */
export function pendingMessagesInMemory() {
	const rows = new Map<string, PendingAccountMessage & { heldUntil: number }>();
	const repository: PendingAccountMessageRepository = {
		add: async (message, { sendWithinMs, holdMs }) => {
			const now = Date.now();
			const row = {
				...message,
				askedAt: new Date(now).toISOString(),
				sendBy: new Date(now + sendWithinMs).toISOString(),
				preparedAt: null,
				heldUntil: now + holdMs,
			};
			rows.set(row.id, row);
			return row;
		},
		claimNext: async (holdMs) => {
			const now = Date.now();
			const row = [...rows.values()].find((one) => one.heldUntil <= now && Date.parse(one.sendBy) > now);
			if (row) row.heldUntil = now + holdMs;
			return row ?? null;
		},
		markPrepared: async (id) => {
			const row = rows.get(id);
			if (row) rows.set(id, { ...row, preparedAt: new Date().toISOString() });
		},
		remove: async (id) => void rows.delete(id),
	};
	return { rows, repository };
}
