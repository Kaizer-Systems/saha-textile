// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import type { Type } from '@angular/core';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { CommissionRuleBuilder } from './commission/builder/commission-rule-builder';
import { Currency } from './currency/currency';
import { PaymentRouting } from './setting/payment-routing/payment-routing';
import { RuleBuilder } from './shipping/builder/rule-builder';
import { ShippingOverview } from './shipping/overview/shipping-overview';

/** A page that can't be read ends its waiting: its reading failed and can be tried again, or nobody has the record. */
interface Page {
	name: string;
	type: Type<{ query: { isFetching: () => boolean } }>;
	read: string;
	/** One record, opened by the id in its address. */
	record?: boolean;
}
const PAGES: Page[] = [
	{ name: 'a shipping rule set', type: RuleBuilder, read: 'shipping/rule-sets/one', record: true },
	{ name: 'a commission rule set', type: CommissionRuleBuilder, read: 'commission/rule-sets/one', record: true },
	{ name: 'the shipping overview', type: ShippingOverview, read: 'shipping/overview' },
	{ name: 'the payment routing', type: PaymentRouting, read: 'payments/routing' },
	{ name: 'the currencies', type: Currency, read: 'fx' },
];
/** The three more askings of a failed reading, one, two and four seconds apart. */
const ASKED_AGAIN = 9000;

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
});
const said = (el: HTMLElement) => el.querySelector('.alert')?.textContent?.replace(/\s+/g, ' ').trim();

it.each(PAGES)('$name says that its reading failed, and is read again when asked', async ({ type, read }) => {
	shop.refuses.set(read, 500);
	const { page, el, settle } = await openForm(shop, type, { id: 'one' });
	await settle(ASKED_AGAIN);
	expect([said(el), el.querySelector('.table-loader')]).toEqual([
		'something_went_wrong_please_try_again try_again',
		null,
	]);
	expect(page.query.isFetching()).toBe(false);
	shop.refuses.delete(read);
	shop.late.set(read, 60_000);
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(page.query.isFetching()).toBe(true);
});

it.each(PAGES.filter((page) => page.record))('$name says at once that nobody has it', async ({ type, read }) => {
	shop.refuses.set(read, 404);
	const { el } = await openForm(shop, type, { id: 'one' });
	expect([said(el), el.querySelector('.table-loader')]).toEqual(['answer_not_found', null]);
});
