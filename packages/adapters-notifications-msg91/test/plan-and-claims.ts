import type { MessageOutboxEntry } from '@saha-textile/contracts';
import type { MessageOutboxClaim } from '@saha-textile/core-domain';
import { vi } from 'vitest';

/** A settings row as the tests give it: the plan limit and what the period has used. */
export type PlanRow = { enabled?: boolean; planLimit: number | null; usedThisPeriod: number } | null;

/**
 * The plan reservation over a settings row read on each call, for the tests that only decide by the row: a send fits
 * while the period stays within the limit, or with no limit or no row. Giving back changes nothing here.
 */
export function planFrom(row: (channel: string, category: string) => PlanRow | Promise<PlanRow>) {
	return {
		reserveUsage: vi.fn(async (input: { channel: string; category: string; by: number }) => {
			const found = await row(input.channel, input.category);
			return !found || found.planLimit === null || found.usedThisPeriod + input.by <= found.planLimit;
		}),
		releaseUsage: vi.fn(async () => undefined),
	};
}

/**
 * The send claim over an earlier row, for the tests that only decide by it: an earlier row under the key answers,
 * otherwise this caller claims the send and its row is recorded in `appended`.
 */
export function claimsFrom(prior: () => Partial<MessageOutboxEntry> | null, appended: Record<string, unknown>[]) {
	return vi.fn(async (entry: MessageOutboxEntry, idempotencyKey: string): Promise<MessageOutboxClaim> => {
		const earlier = prior();
		if (earlier) return { existing: earlier as MessageOutboxEntry };
		appended.push({ ...entry, idempotencyKey });
		return { claimed: entry };
	});
}

/** The plan writes a person or the plan round makes: a send never calls one. */
export const NO_PLAN_CHANGES = {
	addMissingSettings: async () => undefined,
	saveChoices: async () => null,
	startPeriod: async () => false,
	stopAtLimit: async () => false,
};
