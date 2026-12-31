// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';

import { throwError } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	figure,
	list,
	openPage,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
	showsFiguresOnlyWhenRead,
	valuesShown,
} from '@shared/ui/read-failed/read-failed.testing';

import { BusinessList } from './business-list';
import { BusinessPage, type BusinessTab } from './business-page';

/** What a business owes and what it is owed are "nothing" only after an answer. */
const business = {
	id: 'one',
	legalName: 'Roy Textiles LLP',
	tradeName: 'Roy Textiles',
	businessType: 'llp',
	gstin: null,
	pan: null,
	stateCode: '19',
	registeredAddress: { line: '1 College Street', city: 'Kolkata', pin: '700073' },
	contacts: [],
	roles: {
		customer: { zoneId: 'zone_w', creditLimitINR: 100_000, creditDays: 30, standing: 'active' },
		supplier: true,
	},
	kind: 'regular',
	supplier: { paymentTermsDays: 45, usesItemCodes: false },
	setOff: { mode: 'never' },
	addresses: [],
	notes: null,
	active: true,
	revision: 1,
};
const summary = {
	supplier: { id: 'one', legalName: 'Roy Textiles LLP', shortName: 'Roy' },
	owedINR: 0,
	owedBills: 0,
	statement: [],
};
const inBusiness = (tab: BusinessTab) => ({
	type: BusinessPage,
	answers: { 'businesses/one': business },
	open: (page: BusinessPage) => page.tab.set(tab),
});
const statement = { side: 'receivable', openingINR: 0, closingINR: 0, total: 0, rows: [] };

saysNoneOnlyWhenRead([
	list({ name: 'the businesses', read: 'businesses', none: 'no_records_found', type: BusinessList }),
	list({
		name: 'the activity of a business',
		read: 'businesses/one/ledger',
		none: 'biz_no_activity',
		empty: statement,
		...inBusiness('activity'),
	}),
	list({
		name: 'the statement of a business as supplier',
		read: 'suppliers/one/summary',
		none: 'supplier_statement_empty',
		empty: summary,
		...inBusiness('supplier'),
	}),
]);

/** "₹0 owed, the whole limit free" of a business whose balance couldn't be read would let more goods go out on credit. */
const owes = (row: number) => `.tracking-wrapper li:nth-child(${row}) h4`;
const figuresOf = (balances: object, ledger: object) => ({
	'businesses/one': business,
	'businesses/one/balances': balances,
	'businesses/one/ledger': ledger,
	'suppliers/one/summary': summary,
	'businesses/one/account-money': { unspentINR: 0, papers: [] },
});

showsFiguresOnlyWhenRead([
	figure({
		name: 'what we owe a business',
		read: 'businesses/one/balances',
		says: { [owes(2)]: ['— (biz_side_supplier)', '₹0 (biz_side_supplier)'] },
		type: BusinessPage,
		answers: figuresOf({ theyOweUsINR: 40_000, weOweThemINR: 0, setOffOpen: false }, statement),
	}),
]);

saysGoneOnlyWhenGone([
	record({ name: 'a business', read: 'businesses/one', gone: 'biz_not_found', type: BusinessPage }),
]);

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('one account that can’t be read says so above the other’s rows', async () => {
	const shop = new ShopAnswers();
	const all = shop.intercept;
	const intercept: HttpInterceptorFn = (req, next) =>
		req.params.get('side') === 'payable'
			? throwError(() => new HttpErrorResponse({ status: 500, url: req.url }))
			: all(req, next);
	Object.assign(shop, { intercept });
	const row = {
		id: 'r1',
		at: '2026-12-01T10:00:00.000Z',
		side: 'receivable',
		kind: 'receipt',
		documentType: 'receipt',
		documentId: 'd1',
		documentNumber: 'RC/26-27/000009',
		debitINR: 0,
		creditINR: 100,
		balanceINR: 0,
		note: null,
	};
	const { el } = await openPage(shop, {
		...inBusiness('activity'),
		answers: { 'businesses/one': business, 'businesses/one/ledger': { ...statement, rows: [row] } },
	});
	expect([
		el.querySelectorAll('app-read-failed').length,
		el.textContent?.includes('RC/26-27/000009'),
		el.textContent?.includes('biz_no_activity'),
	]).toEqual([1, true, false]);
});

/** The figures of a business as customer: what they owe, their credit used and free, and their money on no order. */
async function standing(refused: string[], answers: Record<string, unknown> = {}) {
	const shop = new ShopAnswers();
	for (const path of refused) shop.refuses.set(`businesses/one/${path}`, 500);
	const { el } = await openPage(shop, {
		...inBusiness('customer'),
		with: { providers: [valuesShown] },
		answers: {
			...figuresOf(
				{ theyOweUsINR: 40_000, weOweThemINR: 0, setOffOpen: false },
				{ ...statement, closingINR: 40_000 },
			),
			...answers,
		},
	});
	const text = (at: string) => el.querySelector(at)?.textContent?.replace(/\s+/g, ' ').trim();
	return {
		owed: text(owes(1)),
		onAccount: text('#biz_account_money'),
		credit: [1, 2].map((part) => text(`.col-md-7 .small span:nth-child(${part})`)),
		percent: el.querySelector('.progress')?.getAttribute('aria-valuenow'),
		bar: el.querySelector<HTMLElement>('.progress-bar')?.style.width,
	};
}

it('what a business owes stands on its balance or its statement, and is a dash without either', async () => {
	const read = {
		owed: '₹40,000 (biz_side_customer)',
		onAccount: undefined,
		credit: ['biz_used ₹40,000', 'biz_available ₹60,000'],
		percent: '40',
		bar: '40%',
	};
	expect(await standing([])).toEqual(read);
	expect(await standing(['balances'])).toEqual(read);
	expect(await standing(['balances', 'ledger'])).toEqual({
		owed: '— (biz_side_customer)',
		onAccount: undefined,
		credit: ['biz_used —', 'biz_available —'],
		percent: null,
		bar: '0%',
	});
});

it('money on no order that couldn’t be read shows a dash, and none shows no line', async () => {
	expect((await standing(['account-money'])).onAccount).toBe('—');
	expect((await standing([])).onAccount).toBeUndefined();
	const held = { 'businesses/one/account-money': { unspentINR: 700, papers: [] } };
	expect((await standing([], held)).onAccount).toBe('₹700');
});
