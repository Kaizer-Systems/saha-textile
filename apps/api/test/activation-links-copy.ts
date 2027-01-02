import type { Customer, PasswordResetToken } from '@saha-textile/contracts';
import type { NotificationPort } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { accountLink } from '../src/auth/account-links';
import { ActivationLinks } from '../src/auth/activation-links';
import { waitingMessagesInMemory } from './waiting-messages-copy';

/** The links that turn on an account staff made, over a test's own customers, with the messages that wait. */
export function activationLinksInMemory(
	stores: {
		notifications: Pick<NotificationPort, 'send'>;
		customers: { findById: (id: string) => Promise<Customer | null> };
	},
	shopOrigin?: string,
) {
	const waiting = waitingMessagesInMemory();
	const rows = new Map<string, PasswordResetToken>();
	const resets = {
		create: vi.fn(async (row: PasswordResetToken) => {
			rows.set(row.tokenHash, row);
			return row;
		}),
		endActivations: vi.fn(async () => 0),
		expireAllForUser: vi.fn(async (userId: string, at: string) => {
			const open = [...rows.values()].filter((row) => row.userId === userId && !row.consumedAt);
			for (const row of open) row.usableUntil = at;
			return open.length;
		}),
		findByHash: vi.fn(async (hash: string) => rows.get(hash) ?? null),
	};
	const verifications = { expireAllForUser: vi.fn(async () => 0) };
	/** The server's keys for messages, today's first. */
	const keys = ['today'];
	const auth = {
		hash: (value: string) => `h:${value}`,
		messageSecrets: (id: string) => keys.map((key) => `${key}-${id}`),
		findByHash: (value: string, lookup: (hash: string) => Promise<unknown>) => lookup(`h:${value}`),
		accountLink: (...[audience, page, token]: [never, never, string]) =>
			accountLink({ media: { shopOrigin } } as never, audience, page, token),
	};
	const links = new ActivationLinks(
		auth as never,
		waiting.service,
		stores.notifications,
		resets,
		stores.customers as never,
		verifications,
	);
	return { links, waiting, rows, resets, verifications, keys };
}
