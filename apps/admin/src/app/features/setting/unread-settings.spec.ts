// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import {
	list,
	openPage,
	record,
	saysGoneOnlyWhenGone,
	saysNoneOnlyWhenRead,
} from '@shared/ui/read-failed/read-failed.testing';

import { GstRegistrationsSettings } from './company/gst-registrations';
import { EDocActivityPage } from './edocs/edoc-activity';
import { LocationPageView, type LocationTab } from './locations/location-page';
import { PaymentMethodsPage } from './payment-methods/payment-methods-page';

/** A location's stock and cash, and the company's GSTINs, are "nothing" only after an answer. */
const location = {
	location: {
		id: 'one',
		name: 'Gariahat store',
		shortCode: 'GRH',
		store: true,
		warehouse: true,
		office: false,
		active: true,
	},
	gstin: '19ABCDE1234F1Z5',
	stockValuePaise: 0,
	pieces: 0,
	openOrders: 0,
	cashToday: { state: 'none', openedAt: null },
	people: [{ userId: 'usr_meera', name: 'Meera Sharma', email: null, roles: ['Location manager'] }],
	orders: [],
	transfers: [],
	mayEdit: true,
};
const inLocation = (tab: LocationTab) => ({
	type: LocationPageView,
	none: 'location_page_nothing',
	answers: { 'locations/one/page': location },
	open: (page: LocationPageView) => page.tab.set(tab),
});

saysNoneOnlyWhenRead([
	list({ name: 'the stock of a location', read: 'locations/one/stock', ...inLocation('stock') }),
	list({ name: 'the cash sheets of a location', read: 'cash/sheets', ...inLocation('cash') }),
	list({ name: 'the profit of a location', read: 'accounts/reports/pl-by-location', ...inLocation('pl') }),
	list({
		name: 'the GSTINs of the company',
		read: 'company/registrations',
		none: 'gst_registrations_none',
		type: GstRegistrationsSettings,
	}),
	list({
		name: 'what was sent for the documents',
		read: 'edocs/activity',
		none: 'edoc_activity_empty',
		type: EDocActivityPage,
	}),
]);

saysGoneOnlyWhenGone([
	record({ name: 'a location', read: 'locations/one/page', gone: 'location_page_not_found', type: LocationPageView }),
]);

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('ways to pay that can’t be read say so, and aren’t "loading" for ever', async () => {
	const shop = new ShopAnswers();
	shop.refuses.set('payment-methods', 500);
	const { el, settle } = await openPage(shop, { type: PaymentMethodsPage });
	const said = () => [!!el.querySelector('app-read-failed'), el.textContent?.includes('pm_loading')];
	expect(said()).toEqual([true, false]);
	shop.refuses.delete('payment-methods');
	shop.late.set('payment-methods', 5000);
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(said()).toEqual([false, true]);
});
