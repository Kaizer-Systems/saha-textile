import type { MessageOutboxEntry, NotificationTemplate } from '@saha-textile/contracts';
import type {
	MessageOutboxClaim,
	MessageOutboxRepository,
	NotificationMessage,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { MSG91_SEND_CLAIM_MS, Msg91NotificationAdapter } from '../src/msg91-notification.adapter.js';

/**
 * Sends on several API copies at once (copy safety): the outbox row under an idempotency key is the claim, so one copy
 * reaches MSG91; the plan's place is taken before sending in one atomic step, so parallel sends never pass the limit.
 * The outbox and the settings here keep the Mongo repositories' rules in memory, with a clock for the claim's time.
 */

type Row = MessageOutboxEntry & { idempotencyKey: string | null; claimedAt: number };

function memoryOutbox(clock: () => number) {
	const rows = new Map<string, Row>();
	const byKey = (key: string) => [...rows.values()].find((row) => row.idempotencyKey === key) ?? null;
	const outbox = {
		rows,
		append: async (entry: MessageOutboxEntry) => {
			rows.set(entry.id, { ...entry, idempotencyKey: null, claimedAt: clock() });
			return entry;
		},
		findByIdempotencyKey: async (key: string) => byKey(key),
		claimSend: async (entry: MessageOutboxEntry, key: string, forMs: number): Promise<MessageOutboxClaim> => {
			const earlier = byKey(key);
			if (!earlier) {
				const row = { ...entry, status: 'queued' as const, idempotencyKey: key, claimedAt: clock() };
				rows.set(row.id, row);
				return { claimed: row };
			}
			const stale = earlier.status === 'queued' && earlier.claimedAt + forMs < clock();
			if (earlier.status !== 'failed' && !stale) return { existing: earlier };
			const row = { ...earlier, status: 'queued' as const, errorMessage: null, claimedAt: clock() };
			rows.set(row.id, row);
			return { claimed: row };
		},
		updateStatus: async (input: {
			entryId: string;
			status: MessageOutboxEntry['status'];
			providerMessageId?: string | null;
			errorMessage?: string | null;
		}) => {
			const row = rows.get(input.entryId) as Row;
			rows.set(input.entryId, {
				...row,
				status: input.status,
				providerMessageId: input.providerMessageId ?? null,
				errorMessage: input.errorMessage ?? null,
				attempts: row.attempts + 1,
			});
		},
	};
	return outbox as typeof outbox & MessageOutboxRepository;
}

/** The plan in memory: the reservation is one step, as the Mongo conditional increment is one write. */
function memoryPlan(planLimit: number | null) {
	const plan = { used: 0 };
	const settings = {
		findSettings: async () => ({ enabled: true, planLimit, usedThisPeriod: plan.used }),
		incrementUsage: vi.fn(async () => plan.used),
		reserveUsage: async ({ by }: { by: number }) => {
			if (planLimit !== null && plan.used + by > planLimit) return false;
			plan.used += by;
			return true;
		},
		releaseUsage: async ({ by }: { by: number }) => {
			plan.used = Math.max(0, plan.used - by);
		},
	} as unknown as NotificationSettingsRepository;
	return { plan, settings };
}

const template = {
	key: 'order_paid',
	channel: 'email',
	status: 'approved',
	emailTemplateId: 'email_order_paid',
} as unknown as NotificationTemplate;

/** MSG91 answering each send when told to, so several sends are in flight together. */
function provider() {
	const waiting: Array<(reply: Response) => void> = [];
	const fetchImpl = vi.fn(() => new Promise<Response>((answer) => waiting.push(answer)));
	const answerAll = (reply: () => Response) => {
		for (const answer of waiting.splice(0)) answer(reply());
	};
	return { fetchImpl, answerAll };
}

function build(options: { planLimit?: number | null; clock?: () => number } = {}) {
	const clock = options.clock ?? (() => Date.now());
	const outbox = memoryOutbox(clock);
	const { plan, settings } = memoryPlan(options.planLimit ?? null);
	const msg91 = provider();
	let ids = 0;
	const adapter = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'orders@sahatextile.com' },
		settings,
		templates: { findByKey: async () => template } as unknown as NotificationTemplateRepository,
		outbox,
		offers: { findByCustomer: async () => null, findByGuestEmail: async () => null },
		fetchImpl: msg91.fetchImpl,
		idFactory: () => `outbox_${(ids += 1)}`,
	});
	return { adapter, outbox, plan, msg91 };
}

const message = (over: Partial<NotificationMessage> = {}): NotificationMessage => ({
	channel: 'email',
	category: 'transactional',
	templateKey: 'order_paid',
	destination: 'buyer@example.test',
	...over,
});
const ok = () => new Response('{"request_id":"req_1"}', { status: 200 });
/** Lets every send started so far reach MSG91 (each awaits a few repository calls first). */
const settle = () => new Promise((done) => setTimeout(done, 0));

describe('two API copies sending under one idempotency key', () => {
	it('reach MSG91 once: the other gets the row being sent, then its result', async () => {
		const { adapter, outbox, msg91, plan } = build();
		const first = adapter.send(message({ idempotencyKey: 'order_paid:ord_1' }));
		const second = adapter.send(message({ idempotencyKey: 'order_paid:ord_1' }));
		await settle();
		expect(msg91.fetchImpl).toHaveBeenCalledTimes(1);
		expect(await second).toEqual({ status: 'queued', providerMessageId: null, outboxEntryId: 'outbox_1' });
		msg91.answerAll(ok);
		expect(await first).toEqual({ status: 'sent', providerMessageId: 'req_1', outboxEntryId: 'outbox_1' });
		expect(outbox.rows.size).toBe(1);
		expect(plan.used).toBe(1);
		// Asked again later, the key answers with what was sent.
		expect(await adapter.send(message({ idempotencyKey: 'order_paid:ord_1' }))).toMatchObject({ status: 'sent' });
		expect(msg91.fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('tries a failed send again under the same key, on the same row, counting only the send MSG91 took', async () => {
		const { adapter, outbox, msg91, plan } = build({ planLimit: 5 });
		const refused = adapter.send(message({ idempotencyKey: 'otp:cus_1' }));
		await settle();
		msg91.answerAll(() => new Response('{"message":"no credit"}', { status: 402 }));
		expect(await refused).toMatchObject({ status: 'failed', outboxEntryId: 'outbox_1' });
		expect(plan.used).toBe(0);
		const retried = adapter.send(message({ idempotencyKey: 'otp:cus_1' }));
		await settle();
		msg91.answerAll(ok);
		expect(await retried).toEqual({ status: 'sent', providerMessageId: 'req_1', outboxEntryId: 'outbox_1' });
		expect(msg91.fetchImpl).toHaveBeenCalledTimes(2);
		expect(outbox.rows.get('outbox_1')).toMatchObject({ status: 'sent', attempts: 3 });
		expect(plan.used).toBe(1);
	});

	it('takes over a send left being sent by a copy that stopped, once its time has run out', async () => {
		let now = Date.parse('2026-12-19T00:00:00Z');
		const { adapter, outbox, msg91 } = build({ clock: () => now });
		// A copy claimed the send and stopped before MSG91 answered.
		const row = { id: 'outbox_dead', status: 'queued', attempts: 1 } as MessageOutboxEntry;
		await outbox.claimSend(row, 'order_paid:ord_2', MSG91_SEND_CLAIM_MS);
		now += MSG91_SEND_CLAIM_MS;
		expect(await adapter.send(message({ idempotencyKey: 'order_paid:ord_2' }))).toMatchObject({
			status: 'queued',
			outboxEntryId: 'outbox_dead',
		});
		expect(msg91.fetchImpl).not.toHaveBeenCalled();
		now += 1;
		const taken = adapter.send(message({ idempotencyKey: 'order_paid:ord_2' }));
		await settle();
		msg91.answerAll(ok);
		expect(await taken).toEqual({ status: 'sent', providerMessageId: 'req_1', outboxEntryId: 'outbox_dead' });
		expect(msg91.fetchImpl).toHaveBeenCalledTimes(1);
	});
});

describe('the plan limit under parallel sends', () => {
	it('lets only as many sends through as the plan has left, and gives back the places MSG91 refused', async () => {
		const { adapter, msg91, plan } = build({ planLimit: 3 });
		const sends = Array.from({ length: 6 }, (_, n) =>
			adapter.send(message({ destination: `buyer${n}@example.test` })),
		);
		await settle();
		expect(msg91.fetchImpl).toHaveBeenCalledTimes(3);
		expect(plan.used).toBe(3);
		// MSG91 refuses one of the three; its place goes back, so the period counts the two it took.
		let answered = 0;
		msg91.answerAll(() => ((answered += 1) === 2 ? new Response('{}', { status: 500 }) : ok()));
		const results = (await Promise.all(sends)).map((result) => result.status).sort();
		expect(results).toEqual([
			'failed',
			'sent',
			'sent',
			'suppressed_plan_limit',
			'suppressed_plan_limit',
			'suppressed_plan_limit',
		]);
		expect(plan.used).toBe(2);
	});
});
