import 'reflect-metadata';

import type { CommunicationSwitch, InvoiceReminder, TaxInvoice } from '@saha-textile/contracts';
import { addDays, type ReminderClaim } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it } from 'vitest';

import { type Mailed, reminderServer } from './reminder-servers';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Both invoice emails start on (owner, 25 Dec 2026), so a shop in use goes from off to on with a release, while it
 * holds unpaid invoices on credit. What its buyers get then, with two servers running their rounds at the same moment:
 * nothing about an invoice nobody sent, one message at most a day about one that was sent, never the ones it missed,
 * and the tax invoice itself only when a person presses the button.
 *
 * The same on MongoDB, where the claim is the database's own: `reminders-switched-on-replica-set.test.ts`.
 */
const DAY0 = '2026-12-01';
const REMINDER = 'payment_reminder';
const INVOICE = 'tax_invoice';
/** `hour` o'clock in India, `day` days after the first of December. */
const at = (day: number, hour: number) =>
	new Date(Date.parse(`${addDays(DAY0, day)}T00:00:00+05:30`) + hour * 3_600_000);
/** Rounds run every hour; these are the first ones before, inside and after the sending hours (9:00 to 20:00). */
const HOURS = [8, 9, 10, 15, 19, 20];
/**
 * The owner's schedule for 30 days' credit, the invoice sent on the day it was made: every 7 days until 7 days before
 * the due day, then 7 and 3 days before it and on it (day 30), then every other day.
 */
const BEFORE_AND_ON_DUE_DAY = [7, 14, 21, 23, 27, 30];
const OWNER_DAYS = [...BEFORE_AND_ON_DUE_DAY, ...Array.from({ length: 20 }, (_, n) => 32 + 2 * n)];

const first = (day: number): InvoiceReminder => ({
	key: 'first',
	stage: 'first',
	on: addDays(DAY0, day),
	sentOn: addDays(DAY0, day),
	at: at(day, 11).toISOString(),
	by: 'adm_1',
	to: 'accounts@example.test',
});

let rows: Map<string, TaxInvoice>;
let mailed: Mailed[];
/** The stored switches; none stored reads the starting state in contracts. */
let stored: Map<string, Pick<CommunicationSwitch, 'on'>>;
let due: Map<string, number>;

/** An unpaid invoice of ₹1,000 on credit, due `dueDay` days after the first of December. */
const invoice = (id: string, dueDay: number, ...reminders: InvoiceReminder[]) => {
	rows.set(id, {
		id,
		number: `TI/${id}`,
		date: DAY0,
		orderId: `ord_${id}`,
		status: 'issued',
		totalINR: 1_000,
		credit: { days: dueDay, dueOn: addDays(DAY0, dueDay) },
		reminders,
	} as unknown as TaxInvoice);
	due.set(`ord_${id}`, 1_000);
};

/** The invoices as the database keeps them; a claim is one guarded write, as the repository's is. */
const invoices = {
	get: async (id: string) => structuredClone(rows.get(id) ?? null),
	listForOrder: async (orderId: string) =>
		structuredClone([...rows.values()].filter((row) => row.orderId === orderId)),
	listOnCredit: async ({
		sent,
		after,
		limit,
	}: {
		sent: boolean;
		after?: { dueOn: string; id: string } | null;
		limit: number;
	}) => {
		const place = (row: { dueOn: string; id: string }) => `${row.dueOn} ${row.id}`;
		return structuredClone(
			[...rows.values()]
				.filter((row) => row.credit && !row.credit.settledOn)
				.filter((row) => sent === !!row.reminders?.some((reminder) => reminder.key === 'first'))
				.map((row) => ({ row, place: place({ dueOn: row.credit?.dueOn ?? '', id: row.id }) }))
				.filter((entry) => !after || entry.place > place(after))
				.sort((a, b) => a.place.localeCompare(b.place))
				.slice(0, limit)
				.map((entry) => entry.row),
		);
	},
	markCreditSettled: async (id: string, day: string) =>
		void Object.assign(rows.get(id)?.credit ?? {}, { settledOn: day }),
	claimReminder: async (id: string, reminder: InvoiceReminder) => {
		const kept = rows.get(id)?.reminders ?? [];
		if (kept.some((row) => row.key === reminder.key || row.sentOn === reminder.sentOn)) return false;
		kept.push(reminder);
		return true;
	},
	releaseReminder: async (id: string, { key, sentOn }: ReminderClaim) => {
		const row = rows.get(id);
		if (row) row.reminders = row.reminders?.filter((one) => one.key !== key || one.sentOn !== sentOn);
	},
};
const server = () =>
	reminderServer({
		invoices,
		switches: { find: async (use, channel) => (stored.get(`${use}.${channel}`) as CommunicationSwitch) ?? null },
		mailed,
		dueINR: (orderId) => due.get(orderId) ?? 0,
	});

/** Both emails as they were before the release: off. */
const off = () => {
	stored.set(`${INVOICE}.email`, { on: false });
	stored.set(`${REMINDER}.email`, { on: false });
};
/** The release: nobody touched a switch, so none is stored and each reads its starting state. */
const release = () => stored.clear();

/** Every round of a day on two servers at once; answers the emails that left. */
async function oneDay(day: number): Promise<Mailed[]> {
	const before = mailed.length;
	const servers = [server(), server()];
	for (const hour of HOURS) await Promise.all(servers.map((one) => one.sweep(at(day, hour))));
	return mailed.slice(before);
}
/** The days on which an email about `id` left, from day `from` to day `to`. */
async function daysMailed(id: string, from: number, to: number): Promise<number[]> {
	const days: number[] = [];
	for (let day = from; day <= to; day += 1)
		for (const mail of await oneDay(day)) if (mail.invoice === `TI/${id}`) days.push(day);
	return days;
}

beforeEach(() => {
	rows = new Map();
	mailed = [];
	stored = new Map();
	due = new Map();
});

describe('payment reminders switched on in a shop that has unpaid invoices on credit', () => {
	it('an invoice nobody ever sent gets nothing, before its due day or long past it, and no round sends the tax invoice', async () => {
		invoice('new', 30);
		invoice('overdue', 5);
		release();
		for (let day = 0; day <= 60; day += 1) expect(await oneDay(day)).toEqual([]);
		expect(rows.get('new')?.reminders).toEqual([]);
		expect(rows.get('overdue')?.reminders).toEqual([]);
	});

	it('an invoice sent weeks ago gets one message on the first day, then only the owner’s days', async () => {
		invoice('sent', 30, first(0));
		off();
		expect(await daysMailed('sent', 1, 27)).toEqual([]);
		// Off, nothing was claimed either: the invoice holds its first send alone.
		expect(rows.get('sent')?.reminders).toHaveLength(1);
		release();
		// Five reminders (days 7, 14, 21, 23 and 27) went by. Day 28 gets the latest alone; the next is the due day's.
		expect(await daysMailed('sent', 28, 38)).toEqual([28, 30, 32, 34, 36, 38]);
		expect(rows.get('sent')?.reminders?.map((row) => row.key)).toEqual([
			'first',
			'before:3',
			'due',
			'overdue:1',
			'overdue:2',
			'overdue:3',
			'overdue:4',
		]);
	});

	it('one long overdue gets one message that day, not one for every other day since', async () => {
		invoice('late', 30, first(0));
		release();
		// Day 60 is an "every other day" day: that day's own reminder, and then 62.
		expect(await daysMailed('late', 60, 63)).toEqual([60, 62]);
		expect(rows.get('late')?.reminders?.map((row) => row.key)).toEqual(['first', 'overdue:15', 'overdue:16']);
	});

	it('whatever day the switch goes on: at most one message that day, and after it exactly the owner’s days', async () => {
		for (let on = 1; on <= 50; on += 1) {
			rows.clear();
			mailed.length = 0;
			invoice('sent', 30, first(0));
			const wentBy = OWNER_DAYS.filter((day) => day <= on);
			const days = await daysMailed('sent', on, 56);
			expect([on, days]).toEqual([
				on,
				[...(wentBy.length ? [on] : []), ...OWNER_DAYS.filter((day) => day > on && day <= 56)],
			]);
			expect(new Set(days).size).toBe(days.length);
		}
	});

	it('many old invoices, read page after page by two servers: each gets one message on the first day', async () => {
		for (let n = 0; n < 230; n += 1) invoice(`old${n}`, 10 + (n % 30), first(n % 5));
		for (let n = 0; n < 5; n += 1) invoice(`unsent${n}`, 10);
		release();
		const mails = await oneDay(45);
		expect(mails).toHaveLength(230);
		expect(new Set(mails.map((mail) => mail.invoice)).size).toBe(230);
		expect(mails.every((mail) => mail.template === REMINDER && !mail.invoice.includes('unsent'))).toBe(true);
	});

	it('one paid meanwhile gets nothing', async () => {
		invoice('paid', 30, first(0));
		due.set('ord_paid', 0);
		release();
		expect(await daysMailed('paid', 28, 40)).toEqual([]);
	});

	it('a switch a person left off stays off: nothing goes and nothing is claimed', async () => {
		invoice('sent', 30, first(0));
		release();
		stored.set(`${REMINDER}.email`, { on: false });
		expect(await daysMailed('sent', 28, 40)).toEqual([]);
		expect(rows.get('sent')?.reminders).toHaveLength(1);
	});

	it('the tax invoice goes when a person presses the button, once a day, and starts the reminders', async () => {
		invoice('pressed', 30);
		release();
		expect(await oneDay(0)).toEqual([]);
		const press = (hour: number) =>
			server().sendInvoice('ord_pressed', 'pressed', { id: 'adm_1' } as never, at(1, hour));
		await expect(press(11)).resolves.toEqual({ id: 'ord_pressed' });
		await expect(press(12)).rejects.toMatchObject({
			response: { issues: [{ code: 'invoice_send_already_today' }] },
		});
		expect(mailed.map((mail) => mail.template)).toEqual([INVOICE]);
		// That day's message is the invoice itself; the first reminder comes a week after it.
		expect(await daysMailed('pressed', 1, 9)).toEqual([8]);
		expect(mailed.map((mail) => mail.template)).toEqual([INVOICE, REMINDER]);
	});
});
