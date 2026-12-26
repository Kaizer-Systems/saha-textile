import type { PartyOpening } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	broughtInBalances,
	openingLeft,
	openingsClosed,
	openingUsed,
	partyOpeningPosting,
	unspentOnAccount,
} from '../src/ledger/party-openings';
import { OpeningEnteredError } from '../src/ports/party-openings.repository';

const DIFFERENCE = { role: 'opening_balance_difference' };
const SUPPLIERS = { role: 'creditors_control' };
const CUSTOMERS = { role: 'debtors_control' };
const ADVANCES = { id: 'led_advances' };

describe('when an opening balance can be entered', () => {
	it('needs the day the books start, and the first year open', () => {
		expect(openingsClosed({ booksStartOn: null, firstYearClosed: false })).toBe('opening_needs_books_start');
		expect(openingsClosed({ booksStartOn: '2026-04-01', firstYearClosed: true })).toBe('opening_year_closed');
		expect(openingsClosed({ booksStartOn: '2026-04-01', firstYearClosed: false })).toBeNull();
	});
});

describe('the same bill entered twice', () => {
	it('is told apart from any other fault by its own name', () => {
		expect(new OpeningEnteredError()).toMatchObject({
			name: 'OpeningEnteredError',
			message: 'opening_already_entered',
		});
	});
});

describe('what an opening balance posts', () => {
	const of = (
		side: PartyOpening['side'],
		kind: PartyOpening['kind'],
		broughtIn = false,
		advances: string | null = null,
	) => partyOpeningPosting({ side, kind, amountINR: 47_200.5 }, broughtIn, advances);
	const pair = (debit: object, credit: object) => [
		{ ledger: debit, debitPaise: 4_720_050 },
		{ ledger: credit, creditPaise: 4_720_050 },
	];

	it('stands each way round against Opening balance difference', () => {
		expect(of('payable', 'bill')).toEqual(pair(DIFFERENCE, SUPPLIERS));
		expect(of('payable', 'advance', false, 'led_advances')).toEqual(pair(ADVANCES, DIFFERENCE));
		expect(of('receivable', 'bill')).toEqual(pair(CUSTOMERS, DIFFERENCE));
		expect(of('receivable', 'advance')).toEqual(pair(DIFFERENCE, CUSTOMERS));
	});

	it('posts nothing for a balance an import brought in, but a supplier’s advance moves to its own ledger', () => {
		expect(of('payable', 'bill', true)).toEqual([]);
		expect(of('receivable', 'bill', true)).toEqual([]);
		expect(of('receivable', 'advance', true)).toEqual([]);
		expect(of('payable', 'advance', true, 'led_advances')).toEqual(pair(ADVANCES, SUPPLIERS));
	});
});

describe('what is left on one, and on an account', () => {
	it('works in whole paise', () => {
		expect(openingLeft({ amountINR: 0.3, paidINR: 0.1 })).toBe(0.2);
		expect([openingUsed({ paidINR: 0 }), openingUsed({ paidINR: 0.01 })]).toEqual([false, true]);
	});

	it('is money of theirs only above what their papers ask for', () => {
		// 1,500 and 1,000 asked, 500 owed on the account: 2,000 of theirs lies there.
		expect(unspentOnAccount([{ dueINR: 1_500 }, { dueINR: 1_000 }], 500)).toBe(2_000);
		expect(unspentOnAccount([], -300)).toBe(300);
		// They owe a bank's charge beside the papers: nothing of theirs is left.
		expect(unspentOnAccount([{ dueINR: 1_000 }], 1_100)).toBe(0);
	});
});

describe('the balances an import brought in', () => {
	const ledgers = [
		{ id: 'led_c', systemKey: 'creditors_control' },
		{ id: 'led_d', systemKey: 'debtors_control' },
		{ id: 'led_x', systemKey: null },
	];
	const line = (ledgerId: string, narration: string, debitPaise: number, creditPaise: number) => ({
		ledgerId,
		narration,
		debitPaise,
		creditPaise,
		locationId: 'loc_1',
	});
	const entry = {
		id: 'jv_import',
		lines: [
			line('led_x', 'Opening balance', 100, 0),
			line('led_c', 'Opening balance · Nila', 0, 4_720_000),
			line('led_c', 'Opening balance · Bela', 50_000, 0),
			line('led_d', 'Opening balance · Asha', 3_000_000, 0),
			line('led_d', 'Opening balance · Rina', 0, 2_500),
			line('led_d', 'Opening balance', 0, 2_500),
		],
	} as never;

	it('are read line by line with what each still has no bill for', () => {
		const against = (at: number, amountINR: number, over: object = {}) => ({
			status: 'standing' as const,
			broughtIn: { voucherId: 'jv_import', line: at },
			amountINR,
			...over,
		});
		const rows = broughtInBalances([entry], ledgers, [
			against(1, 40_000),
			against(1, 200),
			against(1, 7_000, { status: 'undone' }),
			against(3, 30_000),
			against(4, 1, { broughtIn: null }),
		]);
		expect(rows.map(({ name, side, kind, amountINR, leftINR }) => [name, side, kind, amountINR, leftINR])).toEqual([
			['Nila', 'payable', 'bill', 47_200, 7_000],
			['Bela', 'payable', 'advance', 500, 500],
			['Asha', 'receivable', 'bill', 30_000, 0],
			['Rina', 'receivable', 'advance', 25, 25],
		]);
		expect(rows[0]).toMatchObject({ voucherId: 'jv_import', line: 1, locationId: 'loc_1' });
	});
});
