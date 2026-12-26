import { Logger } from '@nestjs/common';
import { OrderSettings, type InvoiceReminder, type Order, type TaxInvoice } from '@saha-textile/contracts';
import type { OnCreditQuery } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreditReminderRound } from '../src/admin-orders/credit-reminder-round';
import type { InvoiceSendOutcome } from '../src/admin-orders/credit-reminders.service';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';

/**
 * Who a payment reminder goes to and when: the timed round over the invoices on credit, "Send a reminder now" and
 * "Send tax invoice" (owner, 24 Dec 2026). What each email says is `credit-reminders-service.test.ts`.
 */

/** 22 Dec 2026, half past eleven in the morning in India: inside the store's sending hours. */
const NOW = new Date('2026-12-22T06:00:00.000Z');
const ACTOR = { id: 'adm_1', name: 'Shop Owner' };

const went = (key: string, on: string): InvoiceReminder => ({
	key,
	stage: key === 'first' ? 'first' : 'weekly',
	on,
	sentOn: on,
	at: `${on}T06:00:00.000Z`,
	by: null,
});
/** An invoice of ₹10,000 on 30 days' credit, first sent on 15 December: its first weekly reminder is today's. */
const invoice = (id = 'inv_1', over: Record<string, unknown> = {}): TaxInvoice =>
	({
		id,
		number: `TI/26-27/${id}`,
		orderId: 'ord_1',
		date: '2026-12-15',
		status: 'issued',
		totalINR: 10_000,
		credit: { days: 30, dueOn: '2027-01-14' },
		reminders: [went('first', '2026-12-15')],
		...over,
	}) as unknown as TaxInvoice;
const unsent = (id = 'inv_1', over: Record<string, unknown> = {}) => invoice(id, { reminders: [], ...over });

function setup(
	over: {
		invoices?: TaxInvoice[];
		orders?: Record<string, Partial<Order> | Error>;
		/** What each order still owes by the money rule; ₹10,000 unless said. */
		dueINR?: Record<string, number>;
		messageOn?: boolean;
		outcomes?: Array<InvoiceSendOutcome | Error>;
		hours?: { sendFromHour: number; sendUntilHour: number };
	} = {},
) {
	const invoices = over.invoices ?? [invoice()];
	const outcomes = [...(over.outcomes ?? [])];
	const settled: string[][] = [];
	const asked: OnCreditQuery[] = [];
	const answer = () => {
		const outcome = outcomes.shift() ?? 'sent';
		if (typeof outcome !== 'string') throw outcome;
		return outcome;
	};
	const send = vi.fn(async (..._args: unknown[]) => answer());
	const sendInvoice = vi.fn(async (..._args: unknown[]) => answer());
	const jobs: JobDefinition[] = [];
	const round = new CreditReminderRound(
		{
			get: async (id: string) => invoices.find((row) => row.id === id) ?? null,
			listForOrder: async (orderId: string) => invoices.filter((row) => row.orderId === orderId),
			listOnCredit: async (query: OnCreditQuery) => {
				asked.push(query);
				const after = query.after?.id;
				const rows = invoices.filter((row) => !!row.reminders?.length === query.sent);
				return rows.slice(after ? rows.findIndex((row) => row.id === after) + 1 : 0).slice(0, query.limit);
			},
			markCreditSettled: async (id: string, on: string) => void settled.push([id, on]),
		} as never,
		{ get: async () => OrderSettings.parse({ creditReminders: { ...over.hours } }) } as never,
		{
			get: async (id: string) => {
				const order = over.orders?.[id] ?? {};
				if (order instanceof Error) throw order;
				return { id, status: 'packed', ...order };
			},
			moneyOf: async (order: Order) => ({
				money: { dueINR: over.dueINR?.[order.id] ?? 10_000, worthINR: 10_000 },
			}),
			detail: async (id: string) => ({ order: { id } }),
		} as never,
		{ messageOn: async () => over.messageOn ?? true, send, sendInvoice } as never,
		{ register: (job: JobDefinition) => void jobs.push(job) } as never,
	);
	return { round, settled, asked, send, sendInvoice, jobs };
}

const warn = vi.spyOn(Logger.prototype, 'warn');
beforeEach(() => {
	warn.mockReset().mockImplementation(() => undefined);
});

describe('the timed round', () => {
	it('sends the reminder that falls today for what is still due, and none before its day', async () => {
		const { round, send, settled } = setup({
			invoices: [invoice(), invoice('inv_2', { orderId: 'ord_2', reminders: [went('first', '2026-12-20')] })],
			dueINR: { ord_1: 6_500 },
		});
		await expect(round.sweep(NOW)).resolves.toEqual({ sent: 1, settled: 0 });
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'ord_1' }),
			expect.objectContaining({ id: 'inv_1' }),
			6_500,
			{ key: 'weekly:1', stage: 'weekly', on: '2026-12-22' },
			null,
			NOW,
		);
		expect(settled).toEqual([]);
	});

	it('marks an invoice settled once nothing is due on it, sent or not: paid, cancelled, or its order cancelled', async () => {
		const { round, send, settled } = setup({
			invoices: [
				unsent('inv_paid', { orderId: 'ord_paid' }),
				invoice('inv_gone', { orderId: 'ord_gone' }),
				// Read as issued, then cancelled before its order's invoices were read.
				invoice('inv_off', { orderId: 'ord_off', status: 'cancelled' }),
			],
			orders: { ord_gone: { status: 'cancelled' } },
			dueINR: { ord_paid: 0 },
		});
		await expect(round.sweep(NOW)).resolves.toEqual({ sent: 0, settled: 3 });
		expect(settled).toEqual([
			['inv_paid', '2026-12-22'],
			['inv_gone', '2026-12-22'],
			['inv_off', '2026-12-22'],
		]);
		expect(send).not.toHaveBeenCalled();
	});

	it('reminds only within the store’s hours in India, and only while the message is switched on', async () => {
		const sentAt = async (time: string, messageOn = true) => {
			const made = setup({ messageOn, hours: { sendFromHour: 9, sendUntilHour: 20 } });
			const { sent } = await made.round.sweep(new Date(time));
			// Outside them the invoices already sent aren't even read.
			expect(made.asked.map((query) => query.sent)).toEqual(sent ? [false, true] : [false]);
			return sent;
		};
		expect(await sentAt('2026-12-22T03:29:00.000Z')).toBe(0);
		expect(await sentAt('2026-12-22T03:30:00.000Z')).toBe(1);
		expect(await sentAt('2026-12-22T14:29:00.000Z')).toBe(1);
		expect(await sentAt('2026-12-22T14:30:00.000Z')).toBe(0);
		expect(await sentAt('2026-12-22T06:00:00.000Z', false)).toBe(0);
	});

	it('goes on with the rest when one invoice fails or its order cannot be read', async () => {
		const others = ['ord_1', 'ord_2', 'ord_3', 'ord_4'];
		const { round, send } = setup({
			invoices: others.map((orderId, i) => invoice(`inv_${i + 1}`, { orderId })),
			orders: { ord_1: new Error('No such order') },
			outcomes: [new Error('mail down'), 'no_email', 'sent'],
		});
		await expect(round.sweep(NOW)).resolves.toEqual({ sent: 1, settled: 0 });
		expect(send).toHaveBeenCalledTimes(3);
		expect(warn.mock.calls).toEqual([['Reminder for TI/26-27/inv_2 skipped: mail down']]);
	});

	it('says so when an invoice nobody sent could not be marked settled, whatever was thrown', async () => {
		const made = setup({ invoices: [unsent()], dueINR: { ord_1: 0 } });
		Object.assign((made.round as unknown as { invoices: object }).invoices, {
			markCreditSettled: async () => Promise.reject('offline'),
		});
		await expect(made.round.sweep(NOW)).resolves.toEqual({ sent: 0, settled: 0 });
		expect(warn.mock.calls).toEqual([['Reminder for TI/26-27/inv_1 skipped: unknown']]);
	});

	it('stops at the first answer that holds for everyone', async () => {
		const { round, send } = setup({
			invoices: [invoice(), invoice('inv_2', { orderId: 'ord_2' })],
			outcomes: ['template_off'],
		});
		await expect(round.sweep(NOW)).resolves.toEqual({ sent: 0, settled: 0 });
		expect(send).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toMatch(/^Payment reminders cannot go now: .*template is not ready to send/);
	});

	it('reads page after page from the last invoice read, and stops between two when it is told to', async () => {
		const many = Array.from({ length: 101 }, (_, i) =>
			unsent(`inv_${i + 1}`, { orderId: `ord_${i + 1}`, credit: { days: 30, dueOn: '2027-01-14' } }),
		);
		const { round, asked } = setup({ invoices: many, messageOn: false });
		await round.sweep(NOW);
		expect(asked).toEqual([
			{ sent: false, after: null, limit: 100 },
			{ sent: false, after: { dueOn: '2027-01-14', id: 'inv_100' }, limit: 100 },
		]);
		const stop = new AbortController();
		stop.abort();
		const stopped = setup();
		await expect(stopped.round.sweep(NOW, stop.signal)).resolves.toEqual({ sent: 0, settled: 0 });
		expect(stopped.send).not.toHaveBeenCalled();
	});

	it('runs hourly under its lease and keeps a run only when a reminder went', async () => {
		const { round, jobs } = setup();
		round.onModuleInit();
		expect(jobs).toEqual([
			expect.objectContaining({ name: 'credit-reminder-round', every: 3_600_000, record: 'work-only' }),
		]);
		const sweep = vi.spyOn(round, 'sweep');
		const context = { signal: new AbortController().signal } as never;
		sweep.mockResolvedValueOnce({ sent: 2, settled: 0 }).mockResolvedValueOnce({ sent: 0, settled: 4 });
		expect(await jobs[0]?.run(context)).toBe('2 reminders sent');
		expect(await jobs[0]?.run(context)).toBeUndefined();
	});
});

describe('Send a reminder now', () => {
	const press = (over: Parameters<typeof setup>[0] = {}, orderId = 'ord_1', invoiceId = 'inv_1') => {
		const made = setup(over);
		return { ...made, answer: made.round.sendNow(orderId, invoiceId, ACTOR, NOW) };
	};
	const refused = (status: number, code: string) => ({ status, response: { issues: [{ code }] } });

	it('sends one whatever the day, claimed for today, and shows the order again', async () => {
		const { answer, send } = press({ invoices: [invoice('inv_1', { reminders: [went('first', '2026-12-21')] })] });
		await expect(answer).resolves.toEqual({ order: { id: 'ord_1' } });
		expect(send.mock.calls[0]?.slice(2)).toEqual([
			10_000,
			{ key: 'asked:2026-12-22', stage: 'asked', on: '2026-12-22' },
			'adm_1',
			NOW,
		]);
	});

	it('refuses an invoice that is not on credit here, one never sent, and one with nothing due', async () => {
		const missing = refused(404, 'reminder_invoice_missing');
		await expect(press({}, 'ord_1', 'inv_9').answer).rejects.toMatchObject(missing);
		await expect(press({}, 'ord_2').answer).rejects.toMatchObject(missing);
		await expect(press({ invoices: [invoice('inv_1', { status: 'cancelled' })] }).answer).rejects.toMatchObject(
			missing,
		);
		await expect(press({ invoices: [invoice('inv_1', { credit: undefined })] }).answer).rejects.toMatchObject(
			missing,
		);
		await expect(press({ invoices: [unsent()] }).answer).rejects.toMatchObject(
			refused(409, 'reminder_invoice_not_sent'),
		);
		await expect(press({ dueINR: { ord_1: 0 } }).answer).rejects.toMatchObject(
			refused(409, 'reminder_nothing_due'),
		);
		await expect(press({ orders: { ord_1: new Error('gone') } }).answer).rejects.toMatchObject(
			refused(409, 'reminder_nothing_due'),
		);
	});

	it('says in words why nothing was sent', async () => {
		await expect(press({ outcomes: ['already_sent'] }).answer).rejects.toMatchObject(
			refused(409, 'reminder_already_sent'),
		);
		await expect(press({ outcomes: ['no_email'] }).answer).rejects.toMatchObject(refused(409, 'reminder_no_email'));
	});

	it('takes today when no day is handed in', async () => {
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		try {
			const { round, send } = setup();
			await round.sendNow('ord_1', 'inv_1', ACTOR);
			expect(send.mock.calls[0]?.[3]).toMatchObject({ key: 'asked:2026-12-22' });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('Send tax invoice', () => {
	const press = (over: Parameters<typeof setup>[0] = {}, orderId = 'ord_1') => {
		const made = setup(over);
		return { ...made, answer: made.round.sendInvoice(orderId, 'inv_1', ACTOR, NOW) };
	};
	const refused = (status: number, code: string) => ({ status, response: { issues: [{ code }] } });

	it('says what is due only on credit, and whether the order has other invoices', async () => {
		const onCredit = press({ invoices: [unsent()] });
		await expect(onCredit.answer).resolves.toEqual({ order: { id: 'ord_1' } });
		expect(onCredit.sendInvoice.mock.calls[0]?.slice(2)).toEqual([10_000, false, 'adm_1', NOW]);
		const paid = press({
			invoices: [
				unsent('inv_1', { credit: undefined }),
				unsent('inv_2'),
				unsent('inv_3', { status: 'cancelled' }),
			],
		});
		await paid.answer;
		expect(paid.sendInvoice.mock.calls[0]?.slice(2, 4)).toEqual([null, true]);
	});

	it('refuses an invoice not in force on this order, an order that cannot be read, and a message not sent', async () => {
		const missing = refused(404, 'invoice_send_missing');
		await expect(press({ invoices: [] }).answer).rejects.toMatchObject(missing);
		await expect(press({}, 'ord_2').answer).rejects.toMatchObject(missing);
		await expect(press({ invoices: [invoice('inv_1', { status: 'cancelled' })] }).answer).rejects.toMatchObject(
			missing,
		);
		await expect(press({ orders: { ord_1: new Error('gone') } }).answer).rejects.toMatchObject(missing);
		await expect(press({ outcomes: ['no_file'] }).answer).rejects.toMatchObject(
			refused(409, 'invoice_send_no_file'),
		);
	});
});
