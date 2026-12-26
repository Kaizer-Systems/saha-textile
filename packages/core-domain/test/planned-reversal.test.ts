import { describe, expect, it } from 'vitest';

import { type FiledGstMonth, plannedReversalDay } from '../src';

import type { JournalLine, PeriodLock } from '@saha-textile/contracts';

/** IB-3: the day a voucher's planned reversal is booked, each case beside why. */
const line = (ledgerId: string, side: 'debitPaise' | 'creditPaise', paise: number): JournalLine => ({
	ledgerId,
	locationId: 'loc_bar',
	debitPaise: 0,
	creditPaise: 0,
	[side]: paise,
	narration: '',
	gstRegistrationId: 'reg_wb',
});
const LEDGERS = new Map([
	['rent', { id: 'rent', roles: [] }],
	['igst', { id: 'igst', roles: ['input_igst'] }],
	['output', { id: 'output', roles: ['output_igst'] }],
	['payable', { id: 'payable', roles: [] }],
] as const);
const ACCRUAL = [line('payable', 'debitPaise', 11_800), line('rent', 'creditPaise', 11_800)];
const WITH_INPUT = [
	line('payable', 'debitPaise', 11_800),
	line('rent', 'creditPaise', 10_000),
	line('igst', 'creditPaise', 1_800),
];
const locked = (...months: string[]): PeriodLock[] =>
	months.map((month) => ({
		month,
		part: 'journal',
		state: 'locked',
		reason: 'Closed',
		by: null,
		at: '2026-12-31T00:00:00.000Z',
		reopenedOn: null,
	}));
const filed = (parts: FiledGstMonth['parts'], ...months: string[]): FiledGstMonth[] =>
	months.map((month) => ({ gstRegistrationId: 'reg_wb', month, parts }));

describe('the day a planned reversal is booked (IB-3)', () => {
	const day = (over: Partial<Parameters<typeof plannedReversalDay>[0]>) =>
		plannedReversalDay({
			day: '2026-12-01',
			today: '2027-02-10',
			part: 'journal',
			lines: ACCRUAL,
			ledgers: LEDGERS as never,
			locks: [],
			filedGst: [],
			mayPostWhenClosed: true,
			...over,
		});

	it.each([
		['its month is open', {}, '2026-12-01'],
		['its month is locked: the next month’s first day', { locks: locked('2026-12') }, '2027-01-01'],
		['two months are locked', { locks: locked('2026-12', '2027-01') }, '2027-02-01'],
		['every month up to today’s is locked', { locks: locked('2026-12', '2027-01', '2027-02') }, null],
		[
			'a filed return never shuts an entry with no GST',
			{ filedGst: filed(['purchases'], '2026-12') },
			'2026-12-01',
		],
		[
			'input tax in a filed month: the whole entry goes to the month that claims, never split',
			{ lines: WITH_INPUT, filedGst: filed(['purchases'], '2026-12', '2027-01') },
			'2027-02-01',
		],
		[
			'its month locked, the next one’s return filed: still one entry, in the month that claims',
			{ lines: WITH_INPUT, locks: locked('2026-12'), filedGst: filed(['purchases'], '2027-01') },
			'2027-02-01',
		],
		[
			'input tax claims in January, but its sales tax is reported there already: both in February',
			{
				lines: [...WITH_INPUT, line('output', 'debitPaise', 900), line('payable', 'creditPaise', 900)],
				filedGst: [...filed(['purchases'], '2026-12'), ...filed(['sales'], '2027-01')],
			},
			'2027-02-01',
		],
		[
			'input tax with no month left to claim in',
			{ lines: WITH_INPUT, filedGst: filed(['purchases'], '2026-12', '2027-01', '2027-02') },
			null,
		],
		[
			'input tax that could go to a month whose own return, filed, holds the entry’s output tax',
			{
				today: '2027-01-31',
				lines: [...WITH_INPUT, line('output', 'creditPaise', 100), line('payable', 'debitPaise', 100)],
				filedGst: [...filed(['purchases'], '2026-12'), ...filed(['sales'], '2027-01')],
			},
			null,
		],
	] as const)('%s', (_why, over, expected) => {
		expect(day(over as never)).toBe(expected);
	});
});
