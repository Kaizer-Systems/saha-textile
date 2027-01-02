// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { FxGateway } from '@core/fx/fx.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsRange } from '@features/accounts/accounts-period';

import { payoutDifference } from './payout-difference';
import { SettlementImportPopup } from './settlement-import-popup';
import { SettlementView } from './settlement-view';
import { SETTLEMENT_TABS, SettlementsPage } from './settlements-page';

import type { ReasonAsk } from '@features/purchasing/shared/reason-popup';
import { choose, optionsOf } from '@shared/ui/select/select.testing';

/** Settlements (accounts brief Q10): the page, a payout's view and importing a payout file. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const payoutRow = (over: Record<string, unknown> = {}) => ({
	reference: 'T1',
	orderId: 'ord_1',
	orderNumber: 'SO-1',
	paymentId: 'pay_1',
	grossPaise: 118_000,
	chargesPaise: 2_360,
	gstPaise: 425,
	keptBackPaise: 0,
	...over,
});
const UNMATCHED = payoutRow({ reference: 'T2', orderId: null, orderNumber: null, paymentId: null });
const settlement = (over: Record<string, unknown> = {}) => ({
	id: 'stl_1',
	kind: 'gateway',
	provider: 'CCAvenue',
	payoutReference: 'UTR1',
	date: '2026-11-24',
	bankAccountId: 'bank_1',
	rows: [payoutRow(), UNMATCHED],
	grossPaise: 236_000,
	chargesPaise: 4_720,
	gstPaise: 850,
	netPaise: 230_430,
	matched: 1,
	voucherId: 'jv_1',
	fileName: 'payout.csv',
	createdAt: '2026-11-25T06:00:00.000Z',
	createdBy: null,
	...over,
});
const LIST = {
	items: [settlement(), settlement({ id: 'stl_2', payoutReference: 'UTR2', rows: [payoutRow()], matched: 1 })],
	total: 45,
	counts: { gateway: 2, cod: 1 },
	unsettled: [
		{
			paymentId: 'pay_9',
			orderId: 'ord_9',
			gateway: 'CCAvenue',
			reference: null,
			receivedOn: '2026-11-10',
			amountINR: 1_500,
		},
		{
			paymentId: 'pay_8',
			orderId: 'ord_8',
			gateway: 'CCAvenue',
			reference: 'CC-778',
			receivedOn: '2026-11-11',
			amountINR: 990,
		},
	],
};
const EMPTY = { items: [], total: 0, counts: {}, unsettled: [] };
/** A refusal as the API sends it: the code, and the values its words name. */
const refusedWith = (code: string, params: Record<string, string> = {}) => ({
	error: { error: { issues: [{ path: ['refused'], code, message: code, params }] } },
});
/** The providers a gateway's file can come from: the gateways' own rows, then a UPI provider. */
const provider = (id: string, name: string, gateway?: string) => ({
	id,
	path: [name],
	merchantId: null,
	bankAccountId: null,
	machines: [],
	...(gateway ? { gateway } : {}),
});
const GATEWAYS = [
	provider('pm_cca', 'CCAvenue', 'ccavenue'),
	provider('pm_paypal', 'PayPal', 'paypal'),
	provider('pm_phonepe', 'PhonePe'),
];

function mount<T>(component: Type<T>, settlements: Record<string, unknown>) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const queries = new QueryClient();
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const opened: { componentInstance: { start: ReturnType<typeof vi.fn> } }[] = [];
	let result: Promise<unknown> = Promise.resolve(true);
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						stl_problem_settlement_net_negative: 'Payout {{payoutReference}} takes off more than it held.',
						stl_problem_bank_account_not_found: 'That bank account is gone.',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: SettlementsGateway, useValue: settlements },
			// Revision 8 (E4): Paid into starts at the gateway's own bank, from Settings › Payment method.
			{
				provide: FxGateway,
				useValue: {
					routing: () =>
						of({
							settings: {
								paysInto: {
									ccavenue: [{ bankAccountId: 'bank_9', from: '2026-11-01' }],
									razorpay: [],
									paypal: [{ bankAccountId: 'bank_7', from: '2026-11-01' }],
								},
							},
						}),
				},
			},
			{
				provide: BanksGateway,
				useValue: { list: vi.fn(() => of({ items: [{ id: 'bank_1', shortName: 'HDFC 1234' }] })) },
			},
			{
				provide: LocationsGateway,
				useValue: {
					list: vi.fn(() =>
						of([
							{ id: 'loc_gar', name: 'Gariahat store', active: true, store: true },
							{ id: 'loc_bar', name: 'Barasat warehouse', active: true, store: false },
							{ id: 'loc_old', name: 'Old store', active: false, store: true },
						]),
					),
				},
			},
			{
				provide: PaymentMethodsGateway,
				useValue: { providers: (kind: string) => of({ providers: kind === 'gateway' ? GATEWAYS : [] }) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.edit']) } },
			{ provide: NgbActiveModal, useValue: active },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn(() => {
						const ref = { componentInstance: { start: vi.fn() }, result };
						opened.push(ref);
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		notifier,
		active,
		invalidate,
		opened,
		closeWith: (value: Promise<unknown>): void => {
			result = value;
		},
	};
}

const element = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;

describe('the Settlements page', () => {
	it('lists the period’s payouts, flags unpaid gateway payments and opens a payout to see or print', async () => {
		const list = vi.fn(() => of(LIST));
		const { fixture, page, opened } = mount(SettlementsPage, { list });
		await settle(fixture);
		expect([...SETTLEMENT_TABS]).toEqual(['gateway', 'cod', 'card_machine']);
		expect(list).toHaveBeenCalledWith({
			kind: 'gateway',
			...accountsRange({ period: 'this_month' }),
			page: 1,
			pageSize: 20,
			show: 'all',
		});
		expect(page.rows()).toHaveLength(2);
		const unsettled = element(fixture, '#stl_unsettled')?.textContent ?? '';
		expect(unsettled).toContain('—');
		expect(unsettled).toContain('CC-778');
		expect(page.allMatched(LIST.items[0] as never)).toBe(false);
		expect(page.allMatched(LIST.items[1] as never)).toBe(true);
		expect(fixture.nativeElement.querySelectorAll('.status-pending')).toHaveLength(1);
		expect(fixture.nativeElement.querySelectorAll('.status-success')).toHaveLength(1);
		expect(element(fixture, 'app-pagination')).not.toBeNull();
		expect(element(fixture, '#stl_tab_cod')?.textContent).toContain('1');

		(element(fixture, 'button[title="view"]') as HTMLButtonElement).click();
		expect(opened[0]?.componentInstance.start).toHaveBeenCalledWith(LIST.items[0], false);
		(element(fixture, 'button[title="stl_print"]') as HTMLButtonElement).click();
		expect(opened[1]?.componentInstance.start).toHaveBeenCalledWith(LIST.items[0], true);
		expect(page.rupees(118_000)).toContain('1,180');
		expect(page.day('2026-11-24')).toBeTruthy();
	});

	it('goes back to the first page on a new kind or period', async () => {
		const list = vi.fn(() => of(LIST));
		const { fixture, page } = mount(SettlementsPage, { list });
		await settle(fixture);
		page.page.set(3);
		(element(fixture, '#stl_tab_cod') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.kind()).toBe('cod');
		expect(page.page()).toBe(1);
		expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'cod', page: 1 }));
		page.page.set(2);
		page.setPeriod({ period: 'custom', from: '2026-10-01', to: '2026-10-31' });
		await settle(fixture);
		expect(page.page()).toBe(1);
		expect(list).toHaveBeenLastCalledWith(
			expect.objectContaining({ kind: 'cod', from: '2026-10-01', to: '2026-10-31', page: 1 }),
		);
	});

	it('says so when a period has no payouts, with no warning and no pages', async () => {
		const { fixture, page } = mount(SettlementsPage, { list: vi.fn(() => of(EMPTY)) });
		expect(page.rows()).toEqual([]);
		await settle(fixture);
		expect(element(fixture, '#stl_unsettled')).toBeNull();
		expect(element(fixture, 'app-pagination')).toBeNull();
		expect(fixture.nativeElement.textContent).toContain('stl_empty');
		expect(element(fixture, '#stl_tab_gateway')?.textContent).toContain('0');
	});

	it('imports a payout file for the kind shown, and reads the list again only once something was saved', async () => {
		const harness = mount(SettlementsPage, { list: vi.fn(() => of(EMPTY)) });
		await settle(harness.fixture);
		harness.page.setKind('cod');
		(element(harness.fixture, '#stl_import') as HTMLButtonElement).click();
		await settle(harness.fixture);
		expect(harness.opened[0]?.componentInstance.start).toHaveBeenCalledWith('cod');
		expect(harness.invalidate).toHaveBeenCalledWith({ queryKey: ['settlements'] });
		harness.invalidate.mockClear();

		harness.closeWith(Promise.resolve(false));
		await harness.page.importFile();
		const closed = Promise.reject(new Error('dismissed'));
		void closed.catch(() => undefined);
		harness.closeWith(closed);
		await harness.page.importFile();
		expect(harness.opened).toHaveLength(3);
		expect(harness.invalidate).not.toHaveBeenCalled();
	});
});

describe('a payout’s view', () => {
	it('shows the payout’s money and rows, an unmatched row in red, and prints', () => {
		const { fixture, page } = mount(SettlementView, {});
		expect(element(fixture, '#stl_view_title')).toBeNull();
		page.start(settlement() as never, false);
		fixture.detectChanges();
		expect(element(fixture, '#stl_view_title')).not.toBeNull();
		const cells = [...fixture.nativeElement.querySelectorAll('tbody td')] as HTMLElement[];
		expect(cells[1]?.textContent).toContain('SO-1');
		expect(cells[1]?.classList.contains('text-danger')).toBe(false);
		// Reference, order, gross, refund taken, charges: the second row starts at the sixth cell.
		expect(cells[6]?.textContent).toContain('stl_not_matched');
		expect(cells[6]?.classList.contains('text-danger')).toBe(true);
		const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
		(element(fixture, '#stl_view_print') as HTMLButtonElement).click();
		expect(print).toHaveBeenCalledTimes(1);
		print.mockRestore();
	});

	it('prints by itself once the rows are drawn when opened to print', async () => {
		const { page } = mount(SettlementView, {});
		const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
		page.start(settlement() as never, true);
		expect(print).not.toHaveBeenCalled();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(print).toHaveBeenCalledTimes(1);
		print.mockRestore();
	});
});

const csv = (name: string, text: string) => ({ name, text: async () => text }) as unknown as File;
const CCAVENUE_FILE = [
	'CCAvenue settlement report,,',
	'Settlement Date,UTR No,Tracking ID,Order No,Txn Amount,TDR,GST',
	'2026-11-24,UTR1,T1,SO-1,"1,180.00",23.60,4.25',
	'2026-11-24,UTR1,T2,SO-2,500.00,10.00,1.80',
	',,T3,SO-3,100.00,2.00,0.36',
].join('\n');
const PREVIEW = {
	payouts: [
		{ ...settlement(), already: false },
		{ ...settlement({ payoutReference: 'UTR0' }), already: true },
	],
};

describe('what a gateway kept back from a payout (revision 7, D2)', () => {
	const PAYPAL_FILE = [
		'Withdrawal ID,Date,Transaction ID,Gross,Fee,Tax on fee,Balance recovery',
		'PAYOUT-88,2026-12-04,PP_1,"3,000.00",120.00,21.60,"1,050.00"',
		'PAYOUT-88,2026-12-04,PP_2,"2,000.00",80.00,14.40,',
	].join('\n');

	it('asks for the column on a gateway’s file only, and reads none from a courier’s', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		await settle(fixture);
		await page.readFile(csv('paypal.csv', PAYPAL_FILE));
		fixture.detectChanges();
		expect(page.columns().keptBack).toBe(6);
		expect(page.fields()).toContain('keptBack');
		expect(element(fixture, '#stl_col_keptBack')).not.toBeNull();
		expect(page.read().rows.map((r) => r.keptBackPaise)).toEqual([105_000, 0]);
		page.setKind('cod');
		fixture.detectChanges();
		expect(page.fields()).not.toContain('keptBack');
		expect(element(fixture, '#stl_col_keptBack')).toBeNull();
		expect(page.read().rows.map((r) => r.keptBackPaise)).toEqual([0, 0]);
	});

	it('shows it beside the charges when checking a gateway’s payouts, and on the payout’s own page', async () => {
		const kept = { ...settlement({ keptBackPaise: 105_000, netPaise: 125_430 }), already: false };
		const preview = vi.fn(() =>
			of({ payouts: [kept, { ...settlement({ payoutReference: 'UTR2' }), keptBackPaise: 0, already: false }] }),
		);
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		await settle(fixture);
		await page.readFile(csv('paypal.csv', PAYPAL_FILE));
		page.bankAccountId.set('bank_1');
		await page.check();
		fixture.detectChanges();
		// Only the payout something was kept back from has the column.
		expect(element(fixture, '#stl_payout_0')?.textContent).toContain('stl_col_kept_back');
		expect(element(fixture, '#stl_payout_1')?.textContent).not.toContain('stl_col_kept_back');
		page.setKind('cod');
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).not.toContain('stl_col_kept_back');

		const view = mount(SettlementView, {});
		view.page.start(settlement({ keptBackPaise: 105_000 }) as never, false);
		view.fixture.detectChanges();
		expect(view.fixture.nativeElement.textContent).toContain('stl_col_kept_back');
		view.page.start(settlement() as never, false);
		view.fixture.detectChanges();
		expect(view.fixture.nativeElement.textContent).not.toContain('stl_col_kept_back');
	});
});

describe('importing a payout file', () => {
	it('starts on the kind it is opened for, with that kind’s usual provider', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		await settle(fixture);
		page.start('cod');
		expect([page.kind(), page.provider()]).toEqual(['cod', 'Shiprocket']);
		(element(fixture, '#stl_kind_gateway') as HTMLInputElement).dispatchEvent(new Event('change'));
		expect([page.kind(), page.provider()]).toEqual(['gateway', 'CCAvenue']);
		fixture.detectChanges();
		expect(optionsOf(element(fixture, '#stl_bank'))).toHaveLength(2);
	});

	it('refuses a file that is not CSV and an empty one, and does nothing with no file', async () => {
		const { page } = mount(SettlementImportPopup, {});
		await page.readFile(null);
		await page.readFile(undefined);
		expect(page.fileName()).toBe('');
		await page.readFile(csv('payout.pdf', 'x'));
		expect([page.fileName(), page.problem()?.key, page.table()]).toEqual(['payout.pdf', 'import_csv_only', []]);
		await page.readFile(csv('empty.csv', ''));
		expect(page.problem()?.key).toBe('bank_import_empty');
	});

	it('reads a CCAvenue file: the heading, each column, the date format and the rows it cannot read', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		await page.readFile(csv('ccavenue.CSV', CCAVENUE_FILE));
		fixture.detectChanges();
		expect(page.problem()).toBeNull();
		expect(page.headingAt()).toBe(1);
		expect(page.heading()).toHaveLength(7);
		expect(page.columns()).toEqual({
			payoutReference: 1,
			date: 0,
			reference: 2,
			gross: 4,
			charges: 5,
			gst: 6,
			salesDate: null,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		});
		expect(page.dateFormat()).toBe('YYYY-MM-DD');
		expect(page.read().rows).toHaveLength(2);
		expect(page.read().problems).toEqual([5]);
		expect(fixture.nativeElement.textContent).toContain('stl_rows_skipped');
		const gst = element(fixture, '#stl_col_gst') as HTMLElement;
		expect(optionsOf(gst).map((option) => option.value)).toEqual(['', '0', '1', '2', '3', '4', '5', '6']);

		page.setColumn('gst', '');
		expect(page.columns().gst).toBeNull();
		page.setColumn('gst', '6');
		expect(page.columns().gst).toBe(6);
	});

	it('names the payouts that wait with the rows that hold them back, here and once the others are in', async () => {
		const imported = vi.fn((_write: { rows: { payoutReference: string }[] }) =>
			of({ saved: [settlement()], skipped: [], unmatched: [], paidBefore: [] }),
		);
		const harness = mount(SettlementImportPopup, { preview: vi.fn(() => of(PREVIEW)), import: imported });
		await settle(harness.fixture);
		await harness.page.readFile(
			csv(
				'gateway.csv',
				[
					'Settlement Date,UTR,Order No,Amount,Currency',
					'2026-11-24,UTR1,SO-1,500,INR',
					'2026-11-24,UTR2,SO-2,500,INR',
					'2026-11-25,UTR2,SO-3,12.50,USD',
					'2026-11-25,UTR3,SO-4,n/a,INR',
					'2026-11-25,UTR2,,40,INR',
				].join('\n'),
			),
		);
		harness.fixture.detectChanges();
		expect(harness.page.waiting()).toBe('UTR2 (4, 6), UTR3 (5)');
		expect(harness.fixture.nativeElement.textContent).toContain('stl_payouts_wait');
		expect(harness.fixture.nativeElement.textContent).not.toContain('stl_rows_skipped');
		harness.page.bankAccountId.set('bank_1');
		await harness.page.check();
		await harness.page.save();
		expect(imported.mock.calls[0]?.[0].rows.map((row) => row.payoutReference)).toEqual(['UTR1']);
		expect(harness.notifier.showError).toHaveBeenCalledWith('stl_payouts_wait');
	});

	it('falls back to the short date format with no date column, or no row under the heading', async () => {
		const { page } = mount(SettlementImportPopup, {});
		await page.readFile(csv('cod.tsv', 'UTR,Order No,Amount\nRM-1,SO-1,100'));
		expect(page.columns().date).toBeNull();
		expect(page.dateFormat()).toBe('DD/MM/YY');
		await page.readFile(csv('heading.txt', 'Settlement Date,UTR No,Tracking ID'));
		expect(page.columns().date).toBe(0);
		expect(page.dateFormat()).toBe('DD/MM/YY');
		expect(page.read().rows).toEqual([]);
	});

	it('is ready with a bank account, a provider and a row read, and checks the file with the API', async () => {
		const preview = vi.fn(() => of(PREVIEW));
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		await settle(fixture);
		await page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		// Revision 8 (E4): Paid into starts at CCAvenue's own bank, and says so.
		expect(page.bankAccountId()).toBe('bank_9');
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).toContain('stl_paid_into_default');
		page.bankAccountId.set('');
		expect(page.ready()).toBe(false);
		await page.check();
		expect(preview).not.toHaveBeenCalled();
		page.bankAccountId.set('bank_1');
		// The gateway is picked, so its name can't be written two ways; one that isn't on the list is typed.
		expect([page.methodRowId(), page.provider(), page.typesName(), page.ready()]).toEqual([
			'pm_cca',
			'CCAvenue',
			false,
			true,
		]);
		page.pickProvider('');
		fixture.detectChanges();
		expect(element(fixture, '#stl_provider')).not.toBeNull();
		expect(page.ready()).toBe(false);
		page.typedName.set('  Cashfree  ');
		expect(page.ready()).toBe(true);
		fixture.detectChanges();
		(element(fixture, '#stl_check') as HTMLButtonElement).click();
		await settle(fixture);
		expect(preview).toHaveBeenCalledWith({
			kind: 'gateway',
			provider: 'Cashfree',
			bankAccountId: 'bank_1',
			fileName: 'ccavenue.csv',
			rows: page.read().rows,
			locationId: null,
			methodRowId: null,
			acceptedPayouts: [],
		});
		expect(page.step()).toBe('check');
		expect(page.preview()).toEqual(PREVIEW);
		expect(page.fresh()).toBe(1);
		expect(page.busy()).toBe(false);
		expect(fixture.nativeElement.textContent).toContain('stl_already');
		expect((element(fixture, '#stl_save') as HTMLButtonElement).disabled).toBe(false);

		(element(fixture, '#stl_back') as HTMLButtonElement).click();
		expect(page.step()).toBe('map');
	});

	it('names the API’s refusal by its code and payout, or says it failed', async () => {
		const preview = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusedWith('settlement_net_negative', { payoutReference: 'UTR1' })))
			.mockReturnValueOnce(throwError(() => new Error('down')));
		const { page } = mount(SettlementImportPopup, { preview });
		await page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		page.bankAccountId.set('bank_1');
		await page.check();
		expect([page.problem(), page.step(), page.busy()]).toEqual([
			{ key: 'stl_problem_settlement_net_negative', params: { payoutReference: 'UTR1' } },
			'map',
			false,
		]);
		await page.check();
		expect(page.problem()?.key).toBe('stl_problem_failed');
	});

	it('saves the new payouts, says how many, and closes', async () => {
		const imported = vi.fn(() => of({ saved: [settlement()], skipped: ['UTR0'], unmatched: [], paidBefore: [] }));
		const harness = mount(SettlementImportPopup, { preview: vi.fn(() => of(PREVIEW)), import: imported });
		await settle(harness.fixture);
		await harness.page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		harness.page.bankAccountId.set('bank_1');
		await harness.page.check();
		harness.fixture.detectChanges();
		(element(harness.fixture, '#stl_save') as HTMLButtonElement).click();
		await settle(harness.fixture);
		expect(imported).toHaveBeenCalledWith(
			expect.objectContaining({ bankAccountId: 'bank_1', fileName: 'ccavenue.csv' }),
		);
		expect(harness.notifier.showSuccess).toHaveBeenCalledWith('stl_saved');
		expect(harness.notifier.showError).not.toHaveBeenCalled();
		expect(harness.active.close).toHaveBeenCalledWith(true);
		// The message dismisses every open pop-up, so the page hears `true` only when the pop-up is closed before it.
		const [closed] = harness.active.close.mock.invocationCallOrder;
		const [said] = harness.notifier.showSuccess.mock.invocationCallOrder;
		expect(closed).toBeLessThan(said ?? 0);
	});

	it('keeps the popup open with the reason when saving is refused, and offers no save when every payout is in', async () => {
		const harness = mount(SettlementImportPopup, {
			preview: vi.fn(() => of({ payouts: [{ ...settlement(), already: true }] })),
			import: vi.fn(() => throwError(() => refusedWith('bank_account_not_found'))),
		});
		await harness.page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		harness.page.bankAccountId.set('bank_1');
		await harness.page.check();
		harness.fixture.detectChanges();
		expect(harness.page.fresh()).toBe(0);
		expect((element(harness.fixture, '#stl_save') as HTMLButtonElement).disabled).toBe(true);
		await harness.page.save();
		expect(harness.page.problem()?.key).toBe('stl_problem_bank_account_not_found');
		expect(harness.active.close).not.toHaveBeenCalled();
		expect(harness.page.rupees(50_000)).toContain('500');
		expect(harness.page.day('2026-11-24')).toBeTruthy();
	});

	it('counts no fresh payout before a check', () => {
		const { page } = mount(SettlementImportPopup, {});
		expect(page.fresh()).toBe(0);
		expect(page.heading()).toEqual([]);
		// The stores aren't read yet, so there is none to choose.
		expect(page.storeChoices()).toEqual([]);
	});
});

describe('a payment paid out again, and a payout undone (C-13)', () => {
	const beyond = {
		currency: 'USD',
		amount: 20,
		paid: 20,
		left: 0,
		pays: 12.5,
		by: [{ provider: 'PayPal', payoutReference: 'UTR0', date: '2026-11-12' }],
	};
	const again = { ...settlement({ rows: [payoutRow({ beyond })] }), already: false, accept: 'a1' };

	it('shows what is paid, what is left and what the row pays, and books the payout only when ticked', async () => {
		const imported = vi.fn((_write: { acceptedPayouts: string[] }) =>
			of({ saved: [], skipped: [], unmatched: [], paidBefore: ['UTR1'] }),
		);
		const preview = vi.fn(() => of({ payouts: [again] }));
		const harness = mount(SettlementImportPopup, { preview, import: imported });
		await settle(harness.fixture);
		await harness.page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		harness.page.bankAccountId.set('bank_1');
		await harness.page.check();
		harness.fixture.detectChanges();
		expect(harness.fixture.nativeElement.textContent).toContain('stl_row_beyond');
		// In the payment's own currency, with the payouts that paid it before.
		const words = harness.page.beyondWords(beyond);
		expect(words.params).toMatchObject({ amount: '$20.00', paid: '$20.00', left: '$0.00', pays: '$12.50' });
		expect([words.key, words.params['by']]).toEqual(['stl_row_beyond', expect.stringContaining('PayPal UTR0, ')]);
		// Never paid out before: the row alone is more than the payment.
		expect(harness.page.beyondWords({ ...beyond, by: [] }).key).toBe('stl_row_beyond_first');

		const save = () => element(harness.fixture, '#stl_save') as HTMLButtonElement;
		const tick = () => element(harness.fixture, '#stl_accept_0') as HTMLInputElement;
		expect([harness.page.fresh(), save().disabled]).toEqual([0, true]);
		tick().click();
		harness.fixture.detectChanges();
		expect([harness.page.fresh(), save().disabled]).toEqual([1, false]);
		tick().click();
		tick().click();
		await harness.page.save();
		expect(imported.mock.calls[0]?.[0].acceptedPayouts).toEqual(['a1']);
		// Another file paid it meanwhile: named, not booked.
		expect(harness.notifier.showError).toHaveBeenCalledWith('stl_paid_before_left');
		// Checked again: nothing stays ticked from an earlier check.
		await harness.page.check();
		expect(harness.page.accepted()).toEqual([]);
	});

	it('undoes a payout from its own view with a reason, and says when and why it was', async () => {
		const undo = vi.fn((_id: string, _reason: string) => of(settlement()));
		const harness = mount(SettlementView, { undo });
		harness.page.start(settlement() as never, false);
		harness.fixture.detectChanges();
		expect(element(harness.fixture, '#stl_view_undone')).toBeNull();
		(element(harness.fixture, '#stl_view_undo') as HTMLButtonElement).click();
		const asked = harness.opened[0]?.componentInstance.start.mock.calls[0]?.[0] as {
			act: (reason: string) => Promise<unknown>;
		};
		await settle(harness.fixture);
		expect(harness.active.close).toHaveBeenCalledWith(true);
		await asked.act('the wrong file');
		expect(undo).toHaveBeenCalledWith('stl_1', 'the wrong file');

		// Closed without undoing: the view stays.
		harness.active.close.mockClear();
		harness.closeWith(Promise.resolve(false));
		await harness.page.undo(settlement() as never);
		expect(harness.active.close).not.toHaveBeenCalled();

		const undone = { on: '2026-11-28', reason: 'the wrong file', at: '', by: null, voucherId: null };
		harness.page.start(settlement({ undone }) as never, false);
		harness.fixture.detectChanges();
		expect(element(harness.fixture, '#stl_view_undone')).not.toBeNull();
		expect(element(harness.fixture, '#stl_view_undo')).toBeNull();
	});

	it('marks an undone payout in the list, says what is paid of a payment, and reads the list again after an undo', async () => {
		const items = [settlement({ undone: { on: '2026-11-28', reason: 'x' } })];
		const unsettled = [{ ...LIST.unsettled[0], paidINR: 600 }];
		const harness = mount(SettlementsPage, { list: vi.fn(() => of({ ...LIST, items, unsettled })) });
		await settle(harness.fixture);
		expect(element(harness.fixture, '.status-danger')?.textContent).toContain('stl_undone');
		expect(element(harness.fixture, '#stl_unsettled')?.textContent).toContain('stl_unsettled_part');
		harness.closeWith(Promise.reject(new Error('closed')));
		await harness.page.open(items[0] as never);
		expect(harness.invalidate).not.toHaveBeenCalled();
		harness.closeWith(Promise.resolve(true));
		await harness.page.open(items[0] as never);
		expect(harness.invalidate).toHaveBeenCalledWith({ queryKey: ['settlements'] });
		expect(harness.notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});
});

describe('a store’s card machine payouts (revision 6, C2)', () => {
	const CARD_FILE = [
		'Settlement Date,UTR,Batch No,Txn Date,Gross,MDR,GST',
		'2026-11-12,UTR441,0441,2026-11-11,"18,500.00",277.50,49.95',
		'2026-11-13,UTR442,0442,2026-11-12,"6,200.00",92.00,16.56',
	].join('\n');
	const cardRow = (salesDate: string, cardSalesPaise: number) =>
		payoutRow({ orderId: null, orderNumber: null, paymentId: null, salesDate, cardSalesPaise });
	const CARD_PREVIEW = {
		payouts: [
			{
				...settlement({ payoutReference: 'UTR441', rows: [cardRow('2026-11-11', 1_850_000)], matched: 1 }),
				already: false,
			},
			{
				...settlement({ payoutReference: 'UTR442', rows: [cardRow('2026-11-12', 0)], matched: 0 }),
				already: false,
			},
		],
	};

	it('names the store’s machine, offers only active stores, and needs a store to be ready', async () => {
		const preview = vi.fn(() => of(CARD_PREVIEW));
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		await settle(fixture);
		(element(fixture, '#stl_kind_card_machine') as HTMLInputElement).dispatchEvent(new Event('change'));
		fixture.detectChanges();
		expect([page.kind(), page.provider()]).toEqual(['card_machine', 'Card machine']);
		expect(page.storeChoices().map((l) => l.id)).toEqual(['loc_gar']);
		expect(optionsOf(element(fixture, '#stl_store'))).toHaveLength(2);
		expect(fixture.nativeElement.textContent).toContain('stl_provider_card');
		await page.readFile(csv('hdfc-pos.csv', CARD_FILE));
		page.bankAccountId.set('bank_1');
		expect(page.read().rows.map((r) => r.salesDate)).toEqual(['2026-11-11', '2026-11-12']);
		expect(page.ready()).toBe(false);
		page.locationId.set('loc_gar');
		expect(page.ready()).toBe(true);
		await page.check();
		expect(preview).toHaveBeenCalledWith(expect.objectContaining({ kind: 'card_machine', locationId: 'loc_gar' }));
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('stl_card_sales_of');
		expect(text).toContain('stl_card_no_sales');
		expect(page.cardMatch(CARD_PREVIEW.payouts[0] as never)).toEqual({
			key: 'stl_card_sales_of',
			days: page.day('2026-11-11'),
		});
		expect(page.cardMatch(CARD_PREVIEW.payouts[1] as never)).toEqual({
			key: 'stl_card_no_sales',
			days: page.day('2026-11-12'),
		});
		// A payout of two batches, one with no card sales: only the day with none is named.
		const mixed = {
			...CARD_PREVIEW.payouts[0],
			rows: [cardRow('2026-11-11', 1), cardRow('2026-11-12', 0)],
			matched: 1,
		};
		expect(page.cardMatch(mixed as never).days).toBe(page.day('2026-11-12'));
	});

	it('says which payouts were left out, with no card sales on their day', async () => {
		const harness = mount(SettlementImportPopup, {
			preview: vi.fn(() => of(CARD_PREVIEW)),
			import: vi.fn(() => of({ saved: [settlement()], skipped: [], unmatched: ['UTR442'], paidBefore: [] })),
		});
		harness.page.start('card_machine');
		harness.page.locationId.set('loc_gar');
		await harness.page.readFile(csv('hdfc-pos.csv', CARD_FILE));
		harness.page.bankAccountId.set('bank_1');
		await harness.page.check();
		await harness.page.save();
		expect(harness.notifier.showError).toHaveBeenCalledWith('stl_unmatched_left');
		expect(harness.active.close).toHaveBeenCalledWith(true);
	});

	it('shows each batch’s card sales day in the payout’s view', () => {
		const { fixture, page } = mount(SettlementView, {});
		page.start(settlement({ kind: 'card_machine', rows: [cardRow('2026-11-11', 1_850_000)] }) as never, false);
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).toContain('stl_col_card_sales');
		expect(fixture.nativeElement.textContent).toContain('stl_card_sales_of');
	});
});

describe('payouts checked against what their payments should have brought (brief 26 revision 8, E4)', () => {
	it('words a payout’s difference, or says nothing when no payment said what it would cost', () => {
		expect(payoutDifference({ expectedPaise: null })).toBeNull();
		expect(payoutDifference({})).toBeNull();
		expect(payoutDifference({ expectedPaise: 100 })).toEqual({
			key: 'stl_difference_none',
			params: {},
			differs: false,
		});
		expect(payoutDifference({ expectedPaise: 100, differencePaise: -1_600, differingRows: 1 })).toEqual({
			key: 'stl_difference_more_one',
			params: { amount: '₹16.00', count: 1 },
			differs: true,
		});
		expect(payoutDifference({ expectedPaise: 100, differencePaise: 500, differingRows: 2 })).toMatchObject({
			key: 'stl_difference_less_many',
			params: { count: 2 },
		});
		expect(payoutDifference({ expectedPaise: 100, differencePaise: 500 })).toMatchObject({
			key: 'stl_difference_less_many',
			params: { count: 0 },
		});
	});

	it('shows only the gateway payouts that differ, and every payout again on a new kind', async () => {
		const list = vi.fn(() => of({ ...LIST, differences: 1 }));
		const { fixture, page } = mount(SettlementsPage, { list });
		await settle(fixture);
		const toggle = element(fixture, '#stl_differences') as HTMLButtonElement;
		expect(toggle.textContent).toContain('1');
		toggle.click();
		await settle(fixture);
		expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'differences', page: 1 }));
		page.toggleDifferences();
		expect(page.show()).toBe('all');
		page.toggleDifferences();
		page.setKind('cod');
		await settle(fixture);
		expect(page.show()).toBe('all');
		expect(element(fixture, '#stl_differences')).toBeNull();
	});

	it('names what was expected and the difference when checking a gateway file, and on the payout’s page', async () => {
		const checked = {
			...settlement({ expectedPaise: 230_430, differencePaise: -1_600, differingRows: 1 }),
			already: false,
		};
		const plain = { ...settlement({ payoutReference: 'UTR2', expectedPaise: null }), already: false };
		const preview = vi.fn(() => of({ payouts: [checked, plain] }));
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		await settle(fixture);
		await page.readFile(csv('ccavenue.csv', CCAVENUE_FILE));
		await page.check();
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('stl_col_expected');
		expect(text).toContain('stl_difference_more_one');
		const view = mount(SettlementView, {});
		view.page.start(settlement({ expectedPaise: 230_430, differencePaise: 0 }) as never, false);
		view.fixture.detectChanges();
		expect(view.fixture.nativeElement.textContent).toContain('stl_difference_none');
	});

	it('moves Paid into with the gateway while it was filled by itself, and keeps a bank picked here', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		await settle(fixture);
		expect(page.bankAccountId()).toBe('bank_9');
		page.pickProvider('pm_paypal');
		fixture.detectChanges();
		expect(page.bankAccountId()).toBe('bank_7');
		page.pickProvider('pm_phonepe');
		fixture.detectChanges();
		expect(page.bankAccountId()).toBe('');
		page.pickProvider('pm_cca');
		fixture.detectChanges();
		expect(page.bankAccountId()).toBe('bank_9');
		page.bankAccountId.set('bank_1');
		page.pickProvider('pm_paypal');
		fixture.detectChanges();
		expect(page.bankAccountId()).toBe('bank_1');
	});

	it('starts Paid into at no bank for a courier, a UPI provider or a gateway that isn’t on the list', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		page.setKind('cod');
		await settle(fixture);
		expect(page.gatewayBank()).toBe('');
		page.setKind('gateway');
		await settle(fixture);
		expect(page.gatewayBank()).toBe('bank_9');
		page.pickProvider('pm_phonepe');
		expect([page.gatewayBank(), page.provider()]).toEqual(['', 'PhonePe']);
		page.pickProvider('');
		expect([page.gatewayBank(), page.provider()]).toEqual(['', '']);
	});
});

describe('a store’s card machine payouts (brief 26 revision 11, K8)', () => {
	it('lists one store’s payouts with their machines and stores, and only card machines by store', async () => {
		const list = vi.fn(() =>
			of({
				...LIST,
				items: [
					settlement({ machines: ['Pine Labs › Plutus 2'], stores: ['Gariahat store'] } as never),
					settlement({ id: 'stl_3' }),
				],
			}),
		);
		const { fixture, page } = mount(SettlementsPage, { list });
		expect(page.storeChoices()).toEqual([]);
		await settle(fixture);
		expect(page.storeChoices().map((s) => s.id)).toEqual(['loc_gar']);
		page.setKind('card_machine');
		page.page.set(3);
		page.setStore('loc_gar');
		await settle(fixture);
		expect(page.page()).toBe(1);
		expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'card_machine', locationId: 'loc_gar' }));
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('Pine Labs › Plutus 2');
		expect(text).toContain('Gariahat store');
		page.setKind('gateway');
		await settle(fixture);
		expect(list).toHaveBeenLastCalledWith(expect.not.objectContaining({ locationId: expect.anything() }));
	});
});

describe('providers’ monthly fee invoices (brief 26 revision 10, H8)', () => {
	const fee = (over: Record<string, unknown> = {}) => ({
		id: 'fi_1',
		methodRowId: 'pm_pine',
		month: '2026-11',
		number: 'PL/11/2026',
		date: '2026-11-30',
		lines: [
			{ what: 'MDR', taxableINR: 1_000, gstINR: 180, how: 'keptFromPayouts', bankLedgerId: null },
			{
				what: 'Terminal rent',
				taxableINR: 500.5,
				gstINR: 90.09,
				how: 'debitedFromBank',
				bankLedgerId: 'led_hdfc',
			},
		],
		provider: 'Pine Labs',
		supplierId: 'sup_pine',
		supplierName: 'Pine Labs Pvt Ltd',
		supplierGstin: '27AAACP1234Q1Z5',
		interState: true,
		status: 'saved',
		booked: { chargesPaise: 100_000, gstPaise: 18_000, payouts: 4 },
		adjustmentVoucherId: null,
		bankVoucherId: null,
		expenseBillId: null,
		createdAt: '2026-11-30T06:00:00.000Z',
		createdBy: null,
		matchedAt: null,
		...over,
	});
	const gateway = (match: () => unknown = () => of(fee({ status: 'matched' }))) => ({
		list: vi.fn(() => of(EMPTY)),
		feeInvoices: vi.fn(() =>
			of([fee(), fee({ id: 'fi_2', status: 'matched', expenseBillId: 'eb_1', supplierGstin: null })]),
		),
		matchFeeInvoice: vi.fn(match),
		unmatchFeeInvoice: vi.fn(() => of(fee())),
	});

	it('shows a month’s fee invoices beside what the payouts booked, and matches one', async () => {
		const settlements = gateway();
		const { fixture, page, invalidate, notifier } = mount(SettlementsPage, settlements);
		await settle(fixture);
		expect(settlements.feeInvoices).not.toHaveBeenCalled();
		element(fixture, '#stl_tab_fees')?.click();
		await settle(fixture);
		expect(settlements.feeInvoices).toHaveBeenCalledWith(page.feeMonth());
		expect(page.feeTotal(fee() as never)).toBe(177_059);
		expect(element(fixture, '#fee_invoices')?.textContent).toContain('Pine Labs Pvt Ltd');
		expect(element(fixture, 'a[href="/expense-bills/eb_1"]')).not.toBeNull();
		element(fixture, '#fee_match_fi_1')?.click();
		await settle(fixture);
		expect(settlements.matchFeeInvoice).toHaveBeenCalledWith('fi_1');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['settlements', 'fee-invoices'] });
		expect(notifier.showSuccess).toHaveBeenCalled();
		expect(page.busy()).toBe(false);
		element(fixture, '#stl_tab_gateway')?.click();
		expect(page.feeView()).toBe(false);
	});

	it('says why a match was refused, by its code when the API names one', async () => {
		const coded = gateway(() => throwError(() => refusedWith('voucher_problem:period_locked')));
		const first = mount(SettlementsPage, coded);
		await first.page.matchFee(fee() as never);
		expect(first.notifier.showError).toHaveBeenCalledWith(
			expect.stringContaining('accounts_problem_period_locked'),
		);
		const plain = mount(
			SettlementsPage,
			gateway(() => throwError(() => new Error('down'))),
		);
		await plain.page.matchFee(fee() as never);
		expect(plain.notifier.showError).toHaveBeenCalledWith(expect.stringContaining('ord_action_failed'));
		expect(plain.page.busy()).toBe(false);
	});

	it('undoes a match made wrongly with a reason, and reads the invoices again only once it is undone (NB-01)', async () => {
		const settlements = gateway();
		const { fixture, opened, invalidate, notifier, closeWith } = mount(SettlementsPage, settlements);
		await settle(fixture);
		element(fixture, '#stl_tab_fees')?.click();
		await settle(fixture);
		// Only a matched invoice can be undone.
		expect(element(fixture, '#fee_unmatch_fi_1')).toBeNull();
		closeWith(Promise.resolve(null));
		element(fixture, '#fee_unmatch_fi_2')?.click();
		await settle(fixture);
		const ask = opened.at(-1)?.componentInstance.start.mock.calls[0]?.[0] as ReasonAsk;
		expect(ask).toMatchObject({
			title: 'undo_fee_match_title',
			body: 'undo_fee_match_body',
			params: { number: 'PL/11/2026' },
		});
		expect(settlements.unmatchFeeInvoice).not.toHaveBeenCalled();
		expect(invalidate).not.toHaveBeenCalled();
		expect(notifier.showSuccess).not.toHaveBeenCalled();

		await ask.act('Matched to the wrong month');
		expect(settlements.unmatchFeeInvoice).toHaveBeenCalledWith('fi_2', 'Matched to the wrong month');
		closeWith(Promise.resolve(true));
		element(fixture, '#fee_unmatch_fi_2')?.click();
		await settle(fixture);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['settlements', 'fee-invoices'] });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});

	it('adds a fee invoice and shows its month, and changes nothing when the pop-up is closed', async () => {
		const { page, opened, invalidate, closeWith } = mount(SettlementsPage, gateway());
		closeWith(Promise.resolve(fee({ month: '2026-10' })));
		await page.addFeeInvoice();
		expect(opened.at(-1)?.componentInstance.start).toHaveBeenCalled();
		expect(page.feeMonth()).toBe('2026-10');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['settlements', 'fee-invoices'] });
		invalidate.mockClear();
		closeWith(Promise.reject(new Error('closed')));
		await page.addFeeInvoice();
		expect(invalidate).not.toHaveBeenCalled();
	});
});

describe('refunds a gateway or card machine took out of a payout (F1, 19 Dec 2026)', () => {
	const REFUND_FILE = [
		'Settlement Date,UTR No,Order No,Txn Type,Txn Amount,TDR,GST',
		'2026-12-18,AXISN26350118842,ST-51,Sale,"4,500.00",81.00,14.58',
		'2026-12-18,AXISN26350118842,ST-58,Sale,"2,500.00",45.00,8.10',
		'2026-12-18,AXISN26350118842,ST-44,Refund,480.00,2.80,0.50',
	].join('\n');
	const refundRow = (over: Record<string, unknown> = {}) =>
		payoutRow({
			reference: 'ST-44',
			orderNumber: 'ST-44',
			paymentId: null,
			grossPaise: 0,
			refundPaise: 48_000,
			chargesPaise: 280,
			gstPaise: 50,
			refundDocument: { type: 'refundVoucher', id: 'rf_14', number: 'RF/26-27/000014' },
			...over,
		});
	// The brief's picture: two payments matched by the gateway's id and a ₹480 refund taken back.
	const PICTURE = {
		...settlement({
			payoutReference: 'AXISN26350118842',
			rows: [
				payoutRow({
					reference: 'tr_51',
					orderNumber: 'ST-51',
					grossPaise: 450_000,
					chargesPaise: 8_100,
					gstPaise: 1_458,
				}),
				payoutRow({
					reference: 'st-58 ',
					orderNumber: 'ST-58',
					grossPaise: 250_000,
					chargesPaise: 4_500,
					gstPaise: 810,
				}),
				refundRow(),
			],
			grossPaise: 700_000,
			refundPaise: 48_000,
			chargesPaise: 12_880,
			gstPaise: 2_318,
			netPaise: 636_802,
			matched: 3,
		}),
		already: false,
	};

	it('reads a refund row from a gateway’s file and offers the refund columns, never on a courier’s', async () => {
		const { fixture, page } = mount(SettlementImportPopup, {});
		await settle(fixture);
		await page.readFile(csv('ccavenue.csv', REFUND_FILE));
		fixture.detectChanges();
		expect([page.columns().rowType, page.fields()]).toEqual([3, expect.arrayContaining(['refund', 'rowType'])]);
		expect(element(fixture, '#stl_col_rowType')).not.toBeNull();
		expect(page.read().rows.map((r) => [r.grossPaise, r.refundPaise])).toEqual([
			[450_000, undefined],
			[250_000, undefined],
			[0, 48_000],
		]);
		page.setKind('card_machine');
		expect(page.fields()).toContain('refund');
		page.setKind('cod');
		fixture.detectChanges();
		expect(page.fields()).not.toContain('refund');
		expect(element(fixture, '#stl_col_rowType')).toBeNull();
		expect(page.read().rows.map((r) => r.refundPaise)).toEqual([undefined, undefined, undefined]);
	});

	it('checks the payout as drawn: each row with what it matched, the refund taken, and the bank’s money', async () => {
		const preview = vi.fn(() => of({ payouts: [PICTURE] }));
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		await settle(fixture);
		await page.readFile(csv('ccavenue.csv', REFUND_FILE));
		page.bankAccountId.set('bank_1');
		await page.check();
		fixture.detectChanges();
		expect(element(fixture, '#stl_import_title')?.textContent).toContain('stl_import_check');
		const block = element(fixture, '#stl_payout_0') as HTMLElement;
		const text = block.textContent ?? '';
		expect(text).toContain('HDFC 1234');
		expect(text).toContain('₹6,368.02');
		expect(text).toContain('stl_col_refund');
		expect(text).toContain('−480.00');
		expect(text).toContain('−483.30');
		expect(text).toContain('stl_refund_note_gateway');
		expect(text).not.toContain('stl_col_kept_back');
		expect(text).not.toContain('stl_col_expected');
		const rows = [...block.querySelectorAll('.d-none tbody tr')] as HTMLElement[];
		expect(rows.map((r) => r.querySelector('small')?.textContent?.trim() ?? '')).toEqual([
			'stl_row_by_gateway',
			'stl_row_by_order',
			'stl_row_refund',
			'',
		]);
		// Phones: one card a row, the refund's card without a gross.
		const cards = [...block.querySelectorAll('.d-lg-none .rounded.border')] as HTMLElement[];
		expect(cards).toHaveLength(3);
		expect(cards[2]?.textContent).not.toContain('stl_col_gross');
		expect(cards[2]?.textContent).toContain('stl_col_refund');
		expect(block.querySelector('.d-lg-none p')?.textContent).toContain('stl_sum_refund');
		// A bank no longer listed shows a dash.
		page.bankAccountId.set('bank_gone');
		expect(page.bankName()).toBe('—');
	});

	it('names a refund that matches nothing, an unmatched payment and a card machine’s batches in red', () => {
		const { page } = mount(SettlementImportPopup, {});
		const loose = refundRow({ refundDocument: null });
		expect(page.rowWhat(loose as never)).toEqual({ key: 'stl_row_refund_none', params: {}, bad: true });
		expect(page.rowWhat(UNMATCHED as never)).toMatchObject({ key: 'stl_row_not_matched', bad: true });
		// A payment found by the gateway's id whose order is gone.
		expect(page.rowWhat(payoutRow({ orderNumber: null }) as never).key).toBe('stl_row_by_gateway');
		page.setKind('card_machine');
		expect(page.rowWhat(payoutRow({ salesDate: '2026-12-17', cardSalesPaise: 100 }) as never)).toMatchObject({
			key: 'stl_card_sales_of',
			bad: false,
		});
		expect(page.rowWhat(payoutRow({ salesDate: '2026-12-17', cardSalesPaise: 0 }) as never).bad).toBe(true);
		expect(page.rowWhat(refundRow() as never).key).toBe('stl_row_refund');
		expect(page.rowCells(payoutRow({ keptBackPaise: 1_000 }) as never).map((c) => c.key)).toEqual([
			'stl_col_gross',
			'stl_col_kept_back',
			'stl_col_charges_only',
			'stl_col_gst',
			'stl_col_row_net',
		]);
		expect(page.sumParts({ ...PICTURE, keptBackPaise: 500 } as never).map((p) => p.key)).toEqual([
			'stl_sum_gross',
			'stl_sum_refund',
			'stl_sum_kept_back',
			'stl_sum_charges',
			'stl_sum_gst',
		]);
		expect([page.amount(-48_330), page.amount(0)]).toEqual(['−483.30', '0.00']);
	});

	it('words a card machine’s refund note, and keeps a courier’s check without the column', async () => {
		const machine = { ...PICTURE, rows: [payoutRow({ salesDate: '2026-12-17', cardSalesPaise: 1 }), refundRow()] };
		const preview = vi.fn(() => of({ payouts: [machine, { ...settlement(), already: false }] }));
		const { fixture, page } = mount(SettlementImportPopup, { preview });
		page.start('card_machine');
		page.locationId.set('loc_gar');
		await page.readFile(csv('pos.csv', REFUND_FILE));
		page.bankAccountId.set('bank_1');
		await page.check();
		fixture.detectChanges();
		expect(element(fixture, '#stl_payout_0')?.textContent).toContain('stl_refund_note_card_machine');
		expect(element(fixture, '#stl_payout_1')?.textContent).not.toContain('stl_refund_note');
		page.setKind('cod');
		fixture.detectChanges();
		expect(element(fixture, '#stl_payout_1')?.textContent).not.toContain('stl_col_refund');
	});

	it('shows the refund on the payout’s page and in the list, never for a courier', async () => {
		const view = mount(SettlementView, {});
		view.page.start(PICTURE as never, false);
		view.fixture.detectChanges();
		const text = view.fixture.nativeElement.textContent as string;
		expect(text).toContain('stl_col_refund');
		expect(text).toContain('−₹480.00');
		expect(text).toContain('stl_row_refund');
		view.page.start(settlement({ kind: 'cod' }) as never, false);
		view.fixture.detectChanges();
		expect(view.fixture.nativeElement.textContent).not.toContain('stl_col_refund');

		const list = vi.fn(() => of({ ...LIST, items: [PICTURE, settlement()] }));
		const { fixture, page } = mount(SettlementsPage, { list, feeInvoices: vi.fn(() => of([])) });
		await settle(fixture);
		const listed = fixture.nativeElement.textContent as string;
		expect(listed).toContain('stl_col_refund');
		expect(listed).toContain('−₹480.00');
		page.setKind('cod');
		await settle(fixture);
		expect(fixture.nativeElement.textContent).not.toContain('stl_col_refund');
	});

	it('spans every column when a tab has no payouts', async () => {
		const { fixture, page } = mount(SettlementsPage, {
			list: vi.fn(() => of(EMPTY)),
			feeInvoices: vi.fn(() => of([])),
		});
		await settle(fixture);
		const span = () => element(fixture, 'tbody td[colspan]')?.getAttribute('colspan');
		expect(span()).toBe('9');
		page.setKind('cod');
		await settle(fixture);
		expect(span()).toBe('8');
		page.setKind('card_machine');
		await settle(fixture);
		expect(span()).toBe('11');
	});
});
