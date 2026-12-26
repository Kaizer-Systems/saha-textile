import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { CreditReminderRound } from '../src/admin-orders/credit-reminder-round';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_');

/**
 * "Send tax invoice" and "Send a reminder now" on the order page: why each sent nothing. The sender's own answers are in
 * `credit-reminders-service.test.ts`; here each becomes a refusal the page has words for.
 */

const actor = { id: 'adm_1', name: 'Staff' };
const NOW = new Date('2026-12-26T06:00:00.000Z');
/** An issued invoice on credit, sent to its buyer once. */
const onCredit = {
	id: 'inv_1',
	orderId: 'ord_1',
	status: 'issued',
	totalINR: 10_000,
	credit: { dueOn: '2026-12-31' },
	reminders: [{ key: 'first', stage: 'first', on: '2026-12-20', sentOn: '2026-12-20' }],
};

function round({
	invoice = onCredit,
	order = { id: 'ord_1', status: 'placed' },
	answer = 'sent',
}: {
	invoice?: Record<string, unknown> | null;
	order?: { id: string; status: string } | null;
	answer?: string;
} = {}) {
	const invoices = { get: async () => invoice, listForOrder: async () => (invoice ? [invoice] : []) };
	const orders = {
		get: async () => order ?? Promise.reject(new Error('gone')),
		moneyOf: async () => ({ money: { dueINR: 10_000, worthINR: 10_000 } }),
		detail: async () => 'the order as it is now',
	};
	const sender = { send: async () => answer, sendInvoice: async () => answer };
	return new CreditReminderRound(invoices as never, {} as never, orders as never, sender as never);
}

const codeOf = (step: Promise<unknown>): Promise<unknown> =>
	step.catch((error: HttpException) => (error.getResponse() as { issues: { code: string }[] }).issues[0]?.code);

const ANSWERS = ['already_sent', 'switched_off', 'template_off', 'cannot_send', 'no_email', 'no_file', 'failed'];

describe('a message about an invoice that did not go', () => {
	it('names the invoice, its first send or what is due when no reminder can be asked', async () => {
		const asked = (state: Parameters<typeof round>[0]) =>
			codeOf(round(state).sendNow('ord_1', 'inv_1', actor, NOW));
		expect(await asked({ invoice: null })).toBe('reminder_invoice_missing');
		expect(await asked({ invoice: { ...onCredit, credit: null } })).toBe('reminder_invoice_missing');
		expect(await asked({ invoice: { ...onCredit, reminders: [] } })).toBe('reminder_invoice_not_sent');
		expect(await asked({ order: null })).toBe('reminder_nothing_due');
		expect(await asked({ order: { id: 'ord_1', status: 'cancelled' } })).toBe('reminder_nothing_due');
		expect(await asked({})).toBe('the order as it is now');
	});

	it('names an invoice that is not issued, or whose order can’t be read, when it is to be sent', async () => {
		const asked = (state: Parameters<typeof round>[0]) =>
			codeOf(round(state).sendInvoice('ord_1', 'inv_1', actor, NOW));
		expect(await asked({ invoice: { ...onCredit, status: 'cancelled' } })).toBe('invoice_send_missing');
		expect(await asked({ order: null })).toBe('invoice_send_missing');
		expect(await asked({})).toBe('the order as it is now');
	});

	it.each(ANSWERS)('says why the sender sent nothing: %s', async (answer) => {
		const name = answer === 'cannot_send' ? 'cannot' : answer;
		expect(await codeOf(round({ answer }).sendNow('ord_1', 'inv_1', actor, NOW))).toBe(`reminder_${name}`);
		const cash = { ...onCredit, credit: null };
		expect(await codeOf(round({ answer, invoice: cash }).sendInvoice('ord_1', 'inv_1', actor, NOW))).toBe(
			answer === 'already_sent' ? 'invoice_send_already_today' : `invoice_send_${name}`,
		);
	});
});
