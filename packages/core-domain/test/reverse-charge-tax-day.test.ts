import { describe, expect, it } from 'vitest';

import { reverseChargeTaxDay, selfInvoicePaymentDayProblem } from '../src/invoicing/self-invoice-rules';
import { GST_RETURN_RULES } from '../src/templates/law-packs';

/**
 * Truth table (audit C4-1.11): the return a self-invoice's reverse-charge tax falls in. Rent received on 1 June, paid on
 * 25 June, self-invoice made on 10 July 2026 (CA round 4, Z1.6). Both answers the CA can give are here: today's rule
 * data (the self-invoice's month) and the other (the earlier of the payment and the self-invoice).
 */
const TODAY = GST_RETURN_RULES.entries;
const EARLIEST = TODAY.map((entry) => (entry.key === 'rcm_tax_period' ? { ...entry, code: 'earliest' } : entry));
const ISSUED = '2026-07-10';
const day = (over: Partial<Parameters<typeof reverseChargeTaxDay>[0]>, filed: string[] = []) =>
	reverseChargeTaxDay({
		issuedOn: ISSUED,
		paidOn: ['2026-06-25'],
		current: ISSUED,
		rules: EARLIEST,
		filed: (month) => filed.includes(month),
		...over,
	});

describe('the day a self-invoice’s tax counts on', () => {
	it.each([
		['the self-invoice’s own day, whatever was paid before', { rules: TODAY }, [], ISSUED],
		['no rule in force: its own day', { rules: [] }, [], ISSUED],
		['earliest: the payment before it', {}, [], '2026-06-25'],
		['earliest: the first of several payments', { paidOn: ['2026-07-05', '2026-06-25'] }, [], '2026-06-25'],
		['earliest: paid after it, or not yet', { paidOn: ['2026-07-20'] }, [], ISSUED],
		['earliest: nothing paid', { paidOn: [] }, [], ISSUED],
		['June’s return is filed: the first one not filed, July’s', {}, ['2026-06'], ISSUED],
		['paid in May, May filed: June’s', { paidOn: ['2026-05-20'] }, ['2026-05'], '2026-06-01'],
		['July’s return holding it is filed: it stays', {}, ['2026-06', '2026-07'], ISSUED],
		['June’s return holding it is filed: it stays there', { current: '2026-06-25' }, ['2026-06'], '2026-06-25'],
		[
			'the payment is cancelled before June is filed: back to its own day',
			{ current: '2026-06-25', paidOn: [] },
			[],
			ISSUED,
		],
	] as const)('%s', (_name, over, filed, expected) => {
		expect(day(over, [...filed])).toBe(expected);
	});
});

describe('the day a self-invoice’s payment may carry', () => {
	it.each([
		['2026-06-25', null],
		['2026-06-01', null],
		['2026-05-31', 'paid_before_received'],
		['2026-07-11', 'paid_in_future'],
	])('%s: %s', (paidOn, problem) => {
		expect(selfInvoicePaymentDayProblem({ paidOn, receivedOn: '2026-06-01', today: ISSUED })).toBe(problem);
	});
});
