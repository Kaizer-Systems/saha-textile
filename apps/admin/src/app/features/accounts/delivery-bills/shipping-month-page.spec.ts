import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { ShippingMonthPage } from './shipping-month-page';

import type { ShippingMonthParcel, ShippingMonthView } from '@saha-textile/contracts';

/** Split-charge brief MS1: Accounts › Shipping: charged and paid. */

const parcel = (patch: Partial<ShippingMonthParcel>): ShippingMonthParcel => ({
	shipmentId: 'shp_1',
	orderId: 'ord_1',
	parcelNumber: 'ST-2611-775359/P1',
	sentOn: '2026-11-30',
	partner: 'Delhivery',
	chargedINR: 0,
	split: null,
	onBillINR: 168,
	oneSum: false,
	...patch,
});
const month = (patch: Partial<ShippingMonthView> = {}): ShippingMonthView => ({
	month: '2026-11',
	charged: { taxableINR: 1_450, gstINR: 174 },
	paid: { taxableINR: 6_120, gstINR: 1_101.6 },
	netINR: 4_670,
	otherINR: 0,
	bills: [
		{
			expenseBillId: 'eb_1',
			supplierId: 'sup_dl',
			supplierName: 'Delhivery',
			billNumber: 'DL/HR/2611/004417',
			taxableINR: 2_840,
			gstINR: 511.2,
			mode: 'itemised',
			rows: 12,
			matched: 10,
			withReason: 2,
			repeated: 0,
		},
		{
			expenseBillId: 'eb_2',
			supplierId: 'sup_dhl',
			supplierName: 'DHL Express',
			billNumber: 'DHL/IN/2611/88321',
			taxableINR: 3_280,
			gstINR: 590.4,
			mode: 'one_sum',
			rows: 0,
			matched: 0,
			withReason: 0,
			repeated: 0,
		},
	],
	parcels: [
		parcel({}),
		parcel({
			shipmentId: null,
			parcelNumber: 'ST-2611-775359/P2',
			sentOn: null,
			partner: null,
			chargedINR: 150,
			split: 'due',
			onBillINR: null,
		}),
		parcel({ parcelNumber: 'ST-2611-768114/P2', chargedINR: 150, split: 'billed', onBillINR: 100 }),
		parcel({ parcelNumber: 'ST-2611-881068/P1', partner: 'DHL', chargedINR: 1_200, onBillINR: null, oneSum: true }),
		parcel({ parcelNumber: 'ST-2611-770000/P1', chargedINR: null, onBillINR: null }),
	],
	unbilled: 1,
	byReason: [{ reason: 'return_to_us', rows: 2, amountINR: 300 }],
	...patch,
});

function setup(view: ShippingMonthView) {
	const gateway = { month: vi.fn(() => of(view)) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ShippingMonthPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						ms_tile_charged_line: 'GST {{gst}}',
						ms_tile_paid_line: 'input {{gst}}',
						ms_tile_net_line: 'paid less charged',
						ms_tile_net_line_ahead: 'charged more',
						ms_tile_gst_more_in: 'more in: {{in}} in, {{out}} out',
						ms_tile_gst_more_out: 'more out: {{out}} out, {{in}} in',
						ms_rows_of: '{{matched}} of {{rows}} rows',
						ms_how_itemised: 'Itemised',
						ms_how_itemised_reason: 'Itemised · {{count}} with a reason',
						ms_how_itemised_reason_one: 'one row with a reason',
						bp_rows_repeated: ' · {{count}} charged again',
						ms_how_one_sum: 'One sum',
						ms_how_not_matched: 'Not matched yet',
						ms_split_billed: '{{amount}} (split)',
						ms_split_due: '{{amount}} (split, due)',
						ms_one_sum_cell: 'in a one-sum bill',
						ms_not_sent: 'not sent yet',
						ms_title: 'Shipping',
						ms_month: 'Month',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: DeliveryBillsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(ShippingMonthPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	return { fixture, page, gateway, loaded: () => vi.waitFor(() => expect(page.query.isSuccess()).toBe(true)) };
}

const today = (moment: string) => vi.useFakeTimers({ now: new Date(moment), toFake: ['Date'] });
afterEach(() => vi.useRealTimers());

describe('month-end shipping: charged and paid (MS1)', () => {
	it('opens on the month India is in, also in the first hours of a year', async () => {
		for (const [moment, asked, words] of [
			['2026-12-31T18:29:59.000Z', '2026-12', 'December 2026'],
			['2026-12-31T18:30:00.000Z', '2027-01', 'January 2027'],
		] as const) {
			today(moment);
			const made = setup(month({ month: asked }));
			await made.loaded();
			expect(made.gateway.month).toHaveBeenCalledWith(asked);
			expect(made.page.monthLabel()).toBe(words);
		}
	});

	it('shows the month’s tiles: charged, paid, what shipping cost us and the GST on each side', async () => {
		today('2026-11-30T06:30:00.000Z');
		const made = setup(month());
		expect(made.page.tiles()).toBeNull();
		await made.loaded();
		made.fixture.detectChanges();
		expect(made.page.tiles()).toEqual({
			charged: '₹1,450',
			chargedLine: 'GST ₹174',
			paid: '₹6,120',
			paidLine: 'input ₹1,101.60',
			net: '₹4,670',
			netLine: 'paid less charged',
			gst: '₹927.60',
			gstLine: 'more in: ₹1,101.60 in, ₹174 out',
		});
		expect(made.page.monthLabel()).toBe('November 2026');
		expect(made.fixture.nativeElement.querySelectorAll('tbody tr').length).toBe(7);
		// Charged more than paid, and more output GST than input.
		const ahead = setup(
			month({ netINR: -50, charged: { taxableINR: 500, gstINR: 90 }, paid: { taxableINR: 450, gstINR: 81 } }),
		);
		await ahead.loaded();
		expect(ahead.page.tiles()).toMatchObject({
			net: '₹50',
			netLine: 'charged more',
			gst: '₹9',
			gstLine: 'more out: ₹90 out, ₹81 in',
		});
	});

	it('says how each bill was matched and what each parcel was charged against the bill', async () => {
		const made = setup(month());
		await made.loaded();
		const [itemised, oneSum] = made.page.query.data()?.bills ?? [];
		expect(made.page.parcelsOn(itemised as never)).toBe('10 of 12 rows');
		expect(made.page.parcelsOn(oneSum as never)).toBe('—');
		expect(made.page.howMatched(itemised as never)).toBe('Itemised · 2 with a reason');
		expect(made.page.howMatched({ ...(itemised as object), withReason: 0 } as never)).toBe('Itemised');
		// One row reads "1 row", not "1 rows".
		expect(made.page.howMatched({ ...(itemised as object), withReason: 1 } as never)).toBe('one row with a reason');
		// A parcel charged for again on the bill waits for its reason, and is said beside how the bill was matched.
		expect(made.page.howMatched({ ...(itemised as object), repeated: 1 } as never)).toBe(
			'Itemised · 2 with a reason · 1 charged again',
		);
		expect(made.page.howMatched(oneSum as never)).toBe('One sum');
		expect(made.page.howMatched({ ...(oneSum as object), mode: 'not_matched' } as never)).toBe('Not matched yet');
		const rows = (made.page.query.data()?.parcels ?? []).map((p) => [
			made.page.charged(p),
			made.page.onBill(p),
			made.page.difference(p),
		]);
		expect(rows).toEqual([
			['₹0', '₹168', '−₹168'],
			['₹150 (split, due)', '—', '—'],
			['₹150 (split)', '₹100', '₹50'],
			['₹1,200', 'in a one-sum bill', '—'],
			['—', '—', '—'],
		]);
		expect(made.page.unbilled().map((p) => p.parcelNumber)).toEqual(['ST-2611-770000/P1']);
		expect(made.fixture.nativeElement.querySelector('#ms_other_routes')).toBeNull();
	});

	it('opens the parcels no bill covers yet from the warning, and closes them again', async () => {
		const made = setup(month());
		await made.loaded();
		made.fixture.detectChanges();
		const list = () => made.fixture.nativeElement.querySelector('#ms_unbilled_list') as HTMLElement | null;
		const show = made.fixture.nativeElement.querySelector('#ms_unbilled_toggle') as HTMLElement;
		expect(list()).toBeNull();
		show.click();
		made.fixture.detectChanges();
		expect(list()?.textContent).toContain('ST-2611-770000/P1');
		show.click();
		made.fixture.detectChanges();
		expect(list()).toBeNull();
	});

	it('adds one row for courier charges in the books on no partner’s bill, so the rows reach the paid total', async () => {
		const made = setup(month({ otherINR: 185 }));
		await made.loaded();
		made.fixture.detectChanges();
		const row = made.fixture.nativeElement.querySelector('#ms_other_routes') as HTMLElement;
		expect(row.textContent).toContain('ms_other_routes');
		expect(row.textContent).toContain('₹185');
		expect(row.textContent).toContain('ms_how_books');
		expect(made.page.signed(-20)).toBe('−₹20');
	});

	it('changes month, and exports the by-parcel table', async () => {
		const made = setup(month());
		await made.loaded();
		made.page.showUnbilled.set(true);
		made.page.setMonth({ period: 'last_month' } as never);
		expect(made.page.showUnbilled()).toBe(false);
		await vi.waitFor(() => expect(made.gateway.month).toHaveBeenCalledWith(made.page.month()));
		const source = await made.page.exportSource();
		expect(source).toMatchObject({ fileName: 'shipping-2026-11', title: 'Shipping', area: 'accounts' });
		expect(source.rows[1]).toEqual(['ST-2611-775359/P2', 'not sent yet', '—', '₹150 (split, due)', '—', '—']);
		expect(source.rows[0]?.[1]).toBe('2026-11-30');
		expect(made.page.unbilled()).toHaveLength(1);
	});

	it('has nothing unbilled before the month is read', () => {
		expect(setup(month()).page.unbilled()).toEqual([]);
	});
});
