import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import {
	type InvoiceReminder,
	type MessageOutboxStatus,
	type Order,
	OrderSettings,
	type TaxInvoice,
} from '@saha-textile/contracts';
import type { NotificationMessage, NotificationStop } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreditRemindersService } from '../src/admin-orders/credit-reminders.service';
import { hashPayToken, PayLinks } from '../src/admin-orders/pay-links';
import { refusalsInWords } from './refusals-in-words';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * The two emails about a tax invoice, one at a time: who each goes to, what it says, and what is left on the invoice
 * when it did not go. When reminders go, day by day: `reminders-switched-on.test.ts`.
 */
const config = {
	jwt: { refreshSecret: 'refresh-key' },
	cookies: { csrfSecret: 'token-key' },
	media: { shopOrigin: 'https://shop.test' },
};
const NOW = new Date('2026-12-22T06:00:00.000Z');
const TODAY = '2026-12-22';

const order = (over: Record<string, unknown> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-632974',
		buyer: { name: 'Rina Das', email: 'rina@example.test', businessId: null },
		...over,
	}) as unknown as Order;
type OnCredit = TaxInvoice & { credit: NonNullable<TaxInvoice['credit']> };
const invoice = (over: Record<string, unknown> = {}): OnCredit =>
	({
		id: 'inv_1',
		number: 'TI/26-27/000006',
		date: TODAY,
		status: 'issued',
		totalINR: 11_548,
		credit: { days: 30, dueOn: '2027-01-21' },
		...over,
	}) as unknown as OnCredit;
const went = (key: string, day: string): InvoiceReminder => ({
	key,
	stage: key === 'first' ? 'first' : 'weekly',
	on: day,
	sentOn: day,
	at: `${day}T06:00:00.000Z`,
	by: null,
});
const business = (over: Record<string, unknown> = {}) => ({
	tradeName: 'Nandini',
	legalName: 'Nandini Boutique LLP',
	contacts: [
		{ email: 'owner@example.test', isAccounts: false },
		{ email: 'accounts@example.test', isAccounts: true },
	],
	...over,
});
const forBusiness = () => order({ buyer: { name: null, email: 'typed@example.test', businessId: 'biz_1' } });

interface Given {
	/** Why the message cannot go; undefined for a sender that only knows whether its channel is on. */
	stop?: NotificationStop | null;
	channelOn?: boolean;
	answer?: string | Error;
	claimed?: boolean;
	/** What the send record says of a message when a claim left behind is looked at; nothing when it never went. */
	became?: MessageOutboxStatus;
	template?: { emailTemplateId: string | null } | null;
	pdf?: 'made' | 'none' | Error | string;
	business?: unknown;
	requests?: unknown[];
	shopOrigin?: string;
}

function build(given: Given = {}) {
	const sent: NotificationMessage[] = [];
	const claims: InvoiceReminder[] = [];
	const released: string[] = [];
	const asked: string[] = [];
	const waiting = waitingMessagesInMemory();
	const { pdf = 'made', answer = 'sent' } = given;
	const service = new CreditRemindersService(
		{
			claimReminder: async (_id, reminder) => {
				if (given.claimed === false) return false;
				claims.push(reminder);
				return true;
			},
			releaseReminder: async (_id, { key, sentOn }) => void released.push(`${key} ${sentOn}`),
		},
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => (given.business ?? null) as never },
		{
			listByOrder: async () => (given.requests ?? []) as never,
			findById: async () => null,
			rekeyToken: async () => false,
		} as never,
		{
			...('stop' in given ? { stoppedNow: async () => given.stop ?? null } : {}),
			isChannelEnabled: async () => given.channelOn ?? true,
			send: async (message: NotificationMessage) => {
				if (answer instanceof Error) throw answer;
				sent.push(message);
				return { status: answer, providerMessageId: null, outboxEntryId: 'o' };
			},
		} as never,
		{ findByKey: async () => (given.template ?? null) as never },
		{
			...config,
			media: { shopOrigin: 'shopOrigin' in given ? given.shopOrigin : config.media.shopOrigin },
		} as never,
		{ withTransaction: (work) => work({} as never) },
		waiting.service,
		{
			statusesOf: async (keys) => {
				asked.push(...keys);
				return given.became ? { [String(keys[0])]: given.became } : {};
			},
		},
		pdf === 'none'
			? undefined
			: ({
					render: async () => {
						if (pdf !== 'made') throw pdf;
						return { filename: 'TI-26-27-000006.pdf', pdf: Buffer.from('%PDF-1.7') };
					},
				} as never),
	);
	return { service, sent, claims, released, waiting, asked };
}

const reminder = { key: 'before:7', stage: 'before' as const, on: '2027-01-14' };
const remind = (given: Given = {}, to: Order = order(), day = NOW) => {
	const made = build(given);
	return { ...made, outcome: made.service.send(to, invoice(), 11_548, reminder, null, day) };
};
const sendInvoice = (
	given: Given = {},
	to: Order = order(),
	row: TaxInvoice = invoice(),
	dueINR: number | null = 11_548,
) => {
	const made = build(given);
	return { ...made, outcome: made.service.sendInvoice(to, row, dueINR, false, 'adm_1', NOW) };
};

beforeEach(() => {
	vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('a payment reminder', () => {
	it('goes to the buyer with the invoice attached, says what is due, and is kept on the invoice', async () => {
		const { outcome, sent, claims, released, waiting } = remind(
			{},
			order({ userId: 'cus_1' }),
			new Date('2027-01-18T06:00:00.000Z'),
		);
		await expect(outcome).resolves.toBe('sent');
		expect(sent).toMatchObject([
			{
				channel: 'email',
				templateKey: 'payment_reminder',
				destination: 'rina@example.test',
				userId: 'cus_1',
				idempotencyKey: 'order:ord_1:payment_reminder:email:inv_1:before:7:2027-01-18',
				variables: {
					name: 'Rina Das',
					invoice_number: 'TI/26-27/000006',
					invoice_date: '22 Dec 2026',
					order_number: 'ST-2612-632974',
					amount: '₹11,548',
					due_date: '21 Jan 2027',
					days: '3 days',
					is_due_today: false,
					is_overdue: false,
					pay_url: '',
				},
				attachments: [{ fileName: 'TI-26-27-000006.pdf', contentType: 'application/pdf' }],
			},
		]);
		expect(claims).toMatchObject([{ key: 'before:7', sentOn: '2027-01-18', to: 'rina@example.test', by: null }]);
		expect([released, waiting.rows.size]).toEqual([[], 0]);
	});

	it('goes to a business’s accounts contact, else its first contact with an email, else the order’s address', async () => {
		const to = async (row: unknown) => {
			const { outcome, sent } = remind({ business: row }, forBusiness());
			await outcome;
			return [sent[0]?.destination, sent[0]?.variables?.['name']];
		};
		expect(await to(business())).toEqual(['accounts@example.test', 'Nandini']);
		expect(
			await to(
				business({
					tradeName: null,
					contacts: [
						{ email: null, isAccounts: true },
						{ email: 'owner@example.test', isAccounts: false },
					],
				}),
			),
		).toEqual(['owner@example.test', 'Nandini Boutique LLP']);
		expect(await to(business({ tradeName: null, legalName: null, contacts: [] }))).toEqual([
			'typed@example.test',
			'',
		]);
		expect(await to(null)).toEqual(['typed@example.test', '']);
	});

	it('carries the payment link staff have out, and none once it ended or when the shop has no address', async () => {
		const id = 'pr_1';
		const live = {
			id,
			status: 'active',
			expiresAt: '2026-12-30T00:00:00.000Z',
			tokenHash: hashPayToken(new PayLinks(config as never).token(id)),
		};
		const link = async (given: Given) => {
			const { outcome, sent } = remind(given);
			await outcome;
			return sent[0]?.variables?.['pay_url'];
		};
		expect(await link({ requests: [live] })).toMatch(/^https:\/\/shop\.test\/pay\/[\w-]{32}$/);
		expect(await link({ requests: [{ ...live, expiresAt: '2026-12-21T00:00:00.000Z' }] })).toBe('');
		expect(await link({ requests: [{ ...live, status: 'paid' }] })).toBe('');
		expect(await link({ requests: [live], shopOrigin: undefined })).toBe('');
	});

	it('claims nothing when it cannot go: no address, switched off, no plan or provider, no file', async () => {
		const none = async (given: Given, to?: Order) => {
			const { outcome, sent, claims } = remind(given, to);
			const answer = await outcome;
			expect([sent, claims]).toEqual([[], []]);
			return answer;
		};
		expect(await none({}, order({ buyer: null }))).toBe('no_email');
		expect(await none({ stop: 'suppressed_use_disabled' })).toBe('switched_off');
		expect(await none({ stop: 'template_disabled' })).toBe('template_off');
		expect(await none({ stop: 'suppressed_plan_limit' })).toBe('cannot_send');
		expect(await none({ channelOn: false })).toBe('switched_off');
		expect(await none({ pdf: 'none' })).toBe('no_file');
		expect(await none({ pdf: new Error('no printer') })).toBe('no_file');
		expect(await none({ pdf: 'no printer' })).toBe('no_file');
	});

	it('gives the day back when the email did not go, and says why', async () => {
		const back = async (given: Given) => {
			const { outcome, released, waiting } = remind(given);
			const answer = await outcome;
			expect([released, waiting.rows.size]).toEqual([[`before:7 ${TODAY}`], 0]);
			return answer;
		};
		expect(await back({ answer: 'suppressed_plan_limit' })).toBe('cannot_send');
		expect(
			await back({ answer: 'failed', template: { emailTemplateId: 'saha_textile_email_payment_reminder' } }),
		).toBe('failed');
		expect(await back({ answer: 'failed', template: { emailTemplateId: null } })).toBe('template_off');
		expect(await back({ answer: 'suppressed_no_consent' })).toBe('template_off');
		expect(await back({ answer: new Error('MSG91 did not answer') })).toBe('failed');
		// An earlier try has no answer yet, or came back from the buyer's mail server: it is never said to be sent.
		const template = { emailTemplateId: 'saha_textile_email_payment_reminder' };
		expect(await back({ answer: 'queued', template })).toBe('failed');
		expect(await back({ answer: 'undelivered', template })).toBe('failed');
	});

	it('is sent when an earlier try under the same key had gone', async () => {
		await expect(remind({ answer: 'delivered' }).outcome).resolves.toBe('sent');
	});

	it('sends nothing when another message took the invoice’s day', async () => {
		const { outcome, sent, released, waiting } = remind({ claimed: false });
		await expect(outcome).resolves.toBe('already_sent');
		expect([sent, released, waiting.rows.size]).toEqual([[], [], 0]);
	});

	it('gives back a claim whose server stopped, unless its email went', async () => {
		const left = async (became?: MessageOutboxStatus) => {
			const { waiting, released, sent, asked } = build({ became });
			const sentAs = `order:ord_1:payment_reminder:email:inv_1:before:7:${TODAY}`;
			const about = { key: 'before:7', sentOn: TODAY, sentAs };
			const id = `order:ord_1:payment_reminder:inv_1:before:7:${TODAY}`;
			await waiting.repository.add(
				{ id, kind: 'invoice', recordId: 'inv_1', about },
				{ sendWithinMs: 60_000, holdMs: 0 },
				{} as never,
			);
			await waiting.service.round(wholeRound);
			expect([sent, waiting.rows.size, asked]).toEqual([[], 0, [sentAs]]);
			return released;
		};
		expect(await left('sent')).toEqual([]);
		expect(await left('delivered')).toEqual([]);
		for (const became of [undefined, 'queued', 'failed', 'suppressed_plan_limit'] as const)
			expect(await left(became)).toEqual([`before:7 ${TODAY}`]);
	});
});

describe('"Send tax invoice"', () => {
	it('sends the invoice of a paid order as its first message, with the buyer’s own order page', async () => {
		const to = order({ userId: 'cus_1', locale: 'bn' });
		const { outcome, sent, claims } = sendInvoice({}, to, invoice({ credit: null }), null);
		await expect(outcome).resolves.toBe('sent');
		expect(claims).toMatchObject([{ key: 'first', stage: 'first', on: TODAY, sentOn: TODAY, by: 'adm_1' }]);
		expect(sent[0]).toMatchObject({
			templateKey: 'tax_invoice',
			idempotencyKey: `order:ord_1:tax_invoice:email:inv_1:first:${TODAY}`,
			variables: {
				is_unpaid: false,
				amount: '',
				credit_days: '',
				due_date: '',
				pay_url: '',
				several_invoices: false,
			},
		});
		expect(String(sent[0]?.variables?.['order_url'])).toContain('/account/order/details/ST-2612-632974');
		expect(String(sent[0]?.variables?.['order_url'])).toContain('/bn/');
		const english = sendInvoice({}, order({ userId: 'cus_1' }));
		await english.outcome;
		expect(String(english.sent[0]?.variables?.['order_url'])).not.toContain('/bn/');
	});

	it('says what is due and by when on an unpaid invoice on credit, and sends it again on a later day', async () => {
		const unpaid = sendInvoice({}, forBusiness(), invoice({ reminders: [went('first', '2026-12-20')] }));
		await expect(unpaid.outcome).resolves.toBe('sent');
		expect(unpaid.claims).toMatchObject([{ key: `again:${TODAY}`, stage: 'again' }]);
		expect(unpaid.sent[0]?.variables).toMatchObject({
			order_url: '',
			is_unpaid: true,
			amount: '₹11,548',
			credit_days: 30,
			due_date: '21 Jan 2027',
		});
		for (const dueINR of [0, null]) {
			const paid = sendInvoice({}, order(), invoice(), dueINR);
			await paid.outcome;
			expect(paid.sent[0]?.variables).toMatchObject({ is_unpaid: false, amount: '' });
		}
	});

	it('claims nothing when it cannot go', async () => {
		const none = async (given: Given, to?: Order) => {
			const { outcome, claims } = sendInvoice(given, to);
			const answer = await outcome;
			expect(claims).toEqual([]);
			return answer;
		};
		expect(await none({}, order({ buyer: null }))).toBe('no_email');
		expect(await none({ stop: 'suppressed_channel_disabled' })).toBe('switched_off');
		expect(await none({ pdf: 'none' })).toBe('no_file');
	});
});

describe('what the order page’s Credit card says', () => {
	const picture = (given: Given, rows: TaxInvoice[], dueINR: number, now = NOW) =>
		build(given).service.picture(rows, { dueINR, worthINR: rows.reduce((sum, row) => sum + row.totalINR, 0) }, now);

	it('says nothing without an invoice on credit, and only what is due once all is paid', async () => {
		expect(await picture({}, [invoice({ credit: null }), invoice({ status: 'cancelled' })], 0)).toEqual({});
		expect(await picture({}, [invoice()], 0)).toEqual({
			invoices: [{ invoiceId: 'inv_1', dueOn: '2027-01-21', dueINR: 0 }],
		});
	});

	it('names the unpaid invoice due first, its next days, and whether reminders are on', async () => {
		const later = invoice({ id: 'inv_2', credit: { days: 45, dueOn: '2027-02-05' } });
		const sent = invoice({ reminders: [went('first', TODAY)] });
		const card = await picture({ stop: null }, [later, sent], 23_096);
		expect(card.invoices).toHaveLength(2);
		expect(card.unpaid).toMatchObject({
			invoiceId: 'inv_1',
			dueINR: 11_548,
			reminders: {
				firstSentOn: TODAY,
				next: ['2026-12-29', '2027-01-05', '2027-01-12'],
				on: true,
				lastSentAt: `${TODAY}T06:00:00.000Z`,
			},
		});
		// On a reminder's day, before the round has sent it: that day first.
		const today = await picture(
			{ stop: 'suppressed_use_disabled' },
			[sent],
			11_548,
			new Date('2026-12-29T02:00:00.000Z'),
		);
		expect(today.unpaid?.reminders).toMatchObject({ next: ['2026-12-29', '2027-01-05', '2027-01-12'], on: false });
	});

	it('an invoice nobody has sent has no days', async () => {
		const card = await build({}).service.picture([invoice()], { dueINR: 11_548, worthINR: 11_548 });
		expect(card.unpaid?.reminders).toMatchObject({ firstSentOn: null, next: [], on: true, lastSentAt: null });
	});
});
