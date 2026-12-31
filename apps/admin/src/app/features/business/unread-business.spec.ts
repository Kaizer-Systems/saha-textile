// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';

import { throwError } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	list,
	openPage,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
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
