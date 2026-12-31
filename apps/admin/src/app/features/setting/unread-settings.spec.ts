// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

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
} from '@shared/ui/read-failed/read-failed.testing';

import { CashBoxesSettings } from './cash-boxes/cash-boxes';
import { GstRegistrationsSettings } from './company/gst-registrations';
import { EDocActivityPage } from './edocs/edoc-activity';
import { GiftCardSettingsPage } from './gift-cards/gift-card-settings';
import { LocationPageView, type LocationTab } from './locations/location-page';
import { LocationsListPage } from './locations/locations-list';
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

const cash = {
	settings: {
		denominations: [{ kind: 'note', valuePaise: 50_000, on: true }],
		rules: { billPhotoOverPaise: 50_000, suspenseDays: 30, autoAcceptUpToPaise: 1_000 },
		updatedAt: null,
	},
	boxes: [],
};

saysNoneOnlyWhenRead([
	list({
		name: 'the cash boxes',
		read: 'cash/settings',
		none: 'cash_no_boxes',
		empty: cash,
		type: CashBoxesSettings,
	}),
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

/** What a form saves is what it was filled with: a form that couldn't be filled would save over what is there. */
showsFiguresOnlyWhenRead([
	figure({
		name: 'the cash boxes, their Add and Save',
		read: 'cash/settings',
		waits: ['#cash_box_add', '#cash_settings_save'],
		type: CashBoxesSettings,
		answers: { 'cash/settings': cash },
	}),
	figure({
		name: 'the gift cards’ rules, their Save',
		read: 'gift-cards/settings',
		waits: ['#gc_settings_save'],
		type: GiftCardSettingsPage,
		answers: {
			'gift-cards/settings': {
				sellOnWebsite: false,
				validityMonths: 24,
				amountsINR: [1_000],
				minINR: 500,
				maxINR: 5_000,
			},
		},
	}),
	figure({
		name: 'the locations',
		read: 'locations',
		says: {
			'#locations_chip_all': ['locations_chip_all', 'locations_chip_all 0'],
			'#locations_chip_inactive': ['locations_chip_inactive', 'locations_chip_inactive 0'],
		},
		type: LocationsListPage,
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
