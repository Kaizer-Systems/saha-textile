// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { ExpenseBillFormPage, blankExpenseLine, expenseLineWrite } from './bill-form';

import type { ExpenseBill } from '@saha-textile/contracts';

/**
 * Brief 26 revision 10 on an expense bill: set against the supplier's advance (H3), their credit and debit notes (H4),
 * equipment on a line (H5), the bill's files and the 15CB certificate (H6), and a prepaid supplier's lines (H3).
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const bill = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	({
		id: 'eb_1',
		number: 'EB/26-27/000007',
		supplierId: 'sup_wb',
		supplierName: 'Bose Properties',
		billNumber: 'BP-77',
		billDate: '2026-11-20',
		locationId: 'loc_b',
		lines: [
			{
				expenseLedgerId: 'rent',
				what: 'Shop rent',
				sac: '',
				taxableINR: 50_000,
				gstRatePct: 18,
				credit: 'claim',
				blockedClause: '',
			},
		],
		note: '',
		status: 'posted',
		interState: false,
		taxableINR: 50_000,
		cgstINR: 4_500,
		sgstINR: 4_500,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: 59_000,
		paidINR: 9_000,
		voucherId: 'jv_1',
		postedAt: null,
		postedBy: null,
		createdAt: '2026-11-20T06:00:00.000Z',
		updatedAt: '2026-11-20T06:00:00.000Z',
		version: 3,
		...over,
	}) as ExpenseBill;
const voucher = (id: string, number: string, amountINR: number) => ({
	id,
	number,
	date: '2026-11-22',
	amountINR,
	mode: 'bank_transfer',
	reference: 'NEFT 42',
});
const at = '2026-01-01T00:00:00.000Z';
const group = (id: string, systemKey: string | null) => ({
	id,
	systemKey,
	parentId: null,
	name: id,
	nature: 'asset',
	order: 0,
	createdAt: at,
	updatedAt: at,
});
const CHART = (banks: number) => ({
	groups: [group('g_bank', 'bank_accounts'), group('g_cash', 'cash_in_hand')],
	ledgers: [
		{ id: 'hdfc', name: 'HDFC current', groupId: 'g_bank', active: true },
		...(banks > 1 ? [{ id: 'sbi', name: 'SBI savings', groupId: 'g_bank', active: true }] : []),
		{ id: 'cash', name: 'Cash', groupId: 'g_cash', active: true },
	],
});

interface Popup {
	close: ReturnType<typeof vi.fn>;
	dismiss: ReturnType<typeof vi.fn>;
	view: EmbeddedViewRef<unknown>;
}

function mount(
	options: {
		bill?: ExpenseBill;
		permissions?: string[];
		banks?: number;
		gateway?: Record<string, unknown>;
		id?: string;
		against?: string;
		prepaidSupplier?: boolean;
	} = {},
) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.ebp-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	let current = options.bill ?? bill();
	const gateway = {
		// Brief 26 revision 10: an advance held (H3) and the bill's files (H6).
		prepayments: vi.fn(() => of({ advanceHeldINR: 0 })),
		attachments: vi.fn(() => of([])),
		get: vi.fn(() => of(current)),
		form: vi.fn(() =>
			of({
				locations: [
					{ id: 'loc_b', name: 'Barasat', stateCode: '19', gstin: '19DBYPS6736R1ZZ', composition: false },
				],
				ledgers: [{ id: 'rent', name: 'Rent' }],
				prepaidLedgerId: 'led_prepaid',
			}),
		),
		paymentVouchers: vi.fn(() => of([voucher('pv_1', 'PV/26-27/000011', 9_000)])),
		pay: vi.fn((id: string, write: { amountINR: number }) => {
			current = { ...current, paidINR: current.paidINR + write.amountINR, version: current.version + 1 };
			return of({ bill: current, voucher: voucher('pv_2', 'PV/26-27/000012', write.amountINR) });
		}),
		...options.gateway,
	} as Record<string, ReturnType<typeof vi.fn>>;
	const chart = vi.fn(() => of(CHART(options.banks ?? 2)));
	const popups: Popup[] = [];
	TestBed.configureTestingModule({
		imports: [
			ExpenseBillFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.id === '' ? {} : { id: options.id ?? 'eb_1' })),
					queryParamMap: of(convertToParamMap(options.against ? { against: options.against } : {})),
					snapshot: { queryParamMap: convertToParamMap(options.against ? { against: options.against } : {}) },
				},
			},
			{
				provide: AssetsGateway,
				useValue: {
					categories: vi.fn(() =>
						of({ categories: [{ key: 'furniture', name: 'Furniture and fittings' }], residualPercent: 5 }),
					),
				},
			},
			{ provide: ExpenseBillsGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart } },
			{
				provide: PurchasingGateway,
				useValue: {
					suppliers: vi.fn(() =>
						of({
							items: [
								{
									id: 'sup_wb',
									shortName: 'Bose',
									legalName: 'Bose Properties',
									gstin: '19AAPFU0939F1ZV',
									stateName: 'West Bengal',
									active: true,
								},
								{
									id: 'sup_msg91',
									shortName: 'MSG91',
									legalName: 'Walkover Web Solutions',
									gstin: '23AABCW1234F1Z5',
									stateName: 'Madhya Pradesh',
									active: true,
									rechargeStyle: options.prepaidSupplier === false ? null : 'prepaid',
								},
							],
							total: 1,
						}),
					),
				},
			},
			{ provide: GstReturnsGateway, useValue: { claimedOn: () => of({ claimedIn: null, taxINR: 0 }) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(
						options.permissions ?? [
							'accounts.index',
							'accounts.edit',
							'accounts.post',
							'purchase.payment',
							'expense_bill.create',
						],
					),
				},
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'ebp-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						popups.push({ ...ref, view });
						return ref;
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(ExpenseBillFormPage, {
		remove: { imports: [Select2] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ExpenseBillFormPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier, gateway, chart, popups };
}
async function opened(options: Parameters<typeof mount>[0] = {}) {
	const harness = mount(options);
	await settle(harness.fixture);
	return harness;
}

const el = <T extends HTMLElement = HTMLElement>(fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as T | null;
const modal = <T extends HTMLElement = HTMLElement>(selector: string) =>
	document.querySelector(`.ebp-test-modal ${selector}`) as T | null;

const click = async (
	fixture: { nativeElement: HTMLElement; whenStable: () => Promise<unknown>; detectChanges: () => void },
	selector: string,
) => {
	(el(fixture, selector) as HTMLElement).click();
	await settle(fixture);
};
const asset = { categoryKey: 'furniture', putToUseOn: '2026-11-20', locationId: '' };

describe('a line of equipment on an expense bill (H5)', () => {
	it('writes a fixed asset’s kind, day and store, and reads it back from a saved bill', () => {
		expect(
			expenseLineWrite({ ...blankExpenseLine(), what: 'Display rack', taxable: '40000', asset }, false),
		).toMatchObject({
			asset: { categoryKey: 'furniture', putToUseOn: '2026-11-20', locationId: null },
		});
		expect(
			expenseLineWrite({ ...blankExpenseLine(), asset: { ...asset, locationId: 'loc_b' } }, false).asset
				?.locationId,
		).toBe('loc_b');
		expect(expenseLineWrite(blankExpenseLine(), false)).not.toHaveProperty('asset');
	});

	it('turns a line into equipment and back, and is ready with its kind and day instead of a ledger', async () => {
		const { page } = await opened({
			bill: bill({
				status: 'draft',
				number: null,
				paidINR: 0,
				lines: [
					{
						...bill().lines[0]!,
						expenseLedgerId: '',
						asset: { categoryKey: 'furniture', putToUseOn: '2026-11-20', locationId: null },
					},
					{
						...bill().lines[0]!,
						asset: { categoryKey: 'furniture', putToUseOn: '2026-11-20', locationId: 'loc_b' },
					},
				],
			}),
		});
		expect(page.lines().map((line) => line.asset?.locationId)).toEqual(['', 'loc_b']);
		expect(page.assetKinds.data()?.categories.map((c) => c.key)).toEqual(['furniture']);
		expect(page.linesReady()).toBe(true);
		page.setAsset(0, { categoryKey: '' });
		expect(page.linesReady()).toBe(false);
		page.setLineKind(0, 'expense');
		expect(page.lines()[0]?.asset).toBeNull();
		page.setAsset(0, { categoryKey: 'furniture' });
		expect(page.lines()[0]?.asset).toBeNull();
		page.setLineKind(0, 'asset');
		expect(page.lines()[0]).toMatchObject({
			expenseLedgerId: '',
			asset: { categoryKey: '', putToUseOn: '2026-11-20' },
		});
		page.billDate.set('');
		page.setLineKind(1, 'asset');
		// The page stays open past midnight in India: the next line switched begins on the new day.
		vi.useFakeTimers({ now: new Date('2026-12-31T18:29:59Z'), toFake: ['Date'] });
		page.setLineKind(1, 'asset');
		expect(page.lines()[1]?.asset?.putToUseOn).toBe('2026-12-31');
		vi.setSystemTime(new Date('2026-12-31T18:30:00Z'));
		page.setLineKind(1, 'asset');
		expect(page.lines()[1]?.asset?.putToUseOn).toBe('2027-01-01');
		vi.useRealTimers();
	});
});

describe('the files kept with a bill (H6)', () => {
	it('lists them and keeps a new list over the bill’s version, reading the files again', async () => {
		const attach = vi.fn(() => of(bill({ version: 4 })));
		const { page, gateway } = await opened({
			gateway: {
				attachments: vi.fn(() => of([{ assetId: 'a1', name: 'bill.pdf', url: 'https://cdn/a1' }])),
				attach,
			},
		});
		expect(page.files.data()).toHaveLength(1);
		await page.keepFiles(bill(), [{ assetId: 'a2', name: 'scan.jpg' }]);
		expect(attach).toHaveBeenCalledWith('eb_1', { attachments: [{ assetId: 'a2', name: 'scan.jpg' }], version: 3 });
		expect(gateway['attachments'].mock.calls.length).toBeGreaterThan(1);
	});

	it('are the bill’s own, with the links as they are read', async () => {
		const attachments = [
			{ assetId: 'a1', name: 'bill.pdf' },
			{ assetId: 'a3', name: 'terms.pdf' },
		];
		const some = await opened({
			bill: bill({ attachments }),
			gateway: { attachments: vi.fn(() => of([{ assetId: 'a1', name: 'bill.pdf', url: 'https://cdn/a1' }])) },
		});
		expect(some.page.keptFiles()).toEqual([
			{ assetId: 'a1', name: 'bill.pdf', url: 'https://cdn/a1' },
			{ assetId: 'a3', name: 'terms.pdf', url: null },
		]);
		const unread = await opened({
			bill: bill({ attachments }),
			gateway: { attachments: vi.fn(() => throwError(() => new Error('unread'))) },
		});
		expect(unread.page.keptFiles().map((file) => file.name)).toEqual(['bill.pdf', 'terms.pdf']);
	});

	it('keeps the first 15CB file picked, or none', async () => {
		const { page } = await opened();
		expect(page.form15cbFiles()).toEqual([]);
		page.keep15cb([
			{ assetId: 'a7', name: '15CB.pdf' },
			{ assetId: 'a8', name: 'other.pdf' },
		]);
		expect(page.form15cbFiles()).toEqual([{ assetId: 'a7', name: '15CB.pdf', url: null }]);
		page.keep15cb([]);
		expect(page.form15cb()).toBeNull();
	});
});

describe('paying before the bill (H3)', () => {
	it('starts a prepaid supplier’s lines on Prepaid expenses, keeping a ledger already picked', async () => {
		const { page } = await opened({ id: '' });
		page.setLine(0, { expenseLedgerId: '' });
		page.addLine();
		page.setLine(1, { expenseLedgerId: 'rent' });
		page.chooseSupplier({ value: 'sup_msg91' } as never);
		expect(page.lines().map((line) => line.expenseLedgerId)).toEqual(['led_prepaid', 'rent']);
		const other = await opened({ id: '', prepaidSupplier: false });
		other.page.chooseSupplier({ value: 'sup_msg91' } as never);
		other.page.chooseSupplier({ value: 'sup_wb' } as never);
		expect(other.page.lines()[0]?.expenseLedgerId).toBe('');
	});

	it('says when it could not be read whether an advance is held, so that a bill paid ahead is not paid again', async () => {
		const { fixture, notifier, popups } = await opened({
			gateway: { prepayments: vi.fn(() => throwError(() => new Error('down'))) },
		});
		await click(fixture, '#eb_pay_open');
		expect(popups).toHaveLength(1);
		expect(notifier.showError.mock.calls).toEqual([['eb_advance_unread']]);
	});

	it('offers the advance held in Pay, sets the bill against it and pays what is left as usual', async () => {
		let now = bill();
		const setOff = vi.fn(() => {
			now = bill({ paidINR: 29_000, version: 4 });
			return of(now);
		});
		const { fixture, page, gateway, notifier, popups } = await opened({
			gateway: { prepayments: vi.fn(() => of({ advanceHeldINR: 20_000 })), setOff, get: vi.fn(() => of(now)) },
		});
		await click(fixture, '#eb_pay_open');
		expect(gateway['prepayments']).toHaveBeenCalledWith('sup_wb');
		expect([page.advanceHeld(), page.setOffAmount()]).toEqual([20_000, 20_000]);
		popups[0]?.view.detectChanges();
		(modal('#eb_set_off') as HTMLButtonElement).click();
		await settle(fixture);
		expect(setOff).toHaveBeenCalledWith('eb_1', { amountINR: 20_000, date: page.paidOn(), version: 3 });
		expect([page.advanceHeld(), page.amount()]).toEqual([0, '30000']);
		expect(notifier.showSuccess).toHaveBeenCalled();
		expect(popups[0]?.close).not.toHaveBeenCalled();
	});

	it('closes Pay once the advance settles the whole bill, and opens with no advance when it can’t be read', async () => {
		let now = bill();
		const setOff = vi.fn(() => {
			now = bill({ paidINR: 59_000, version: 4 });
			return of(now);
		});
		const full = await opened({
			gateway: { prepayments: vi.fn(() => of({ advanceHeldINR: 80_000 })), setOff, get: vi.fn(() => of(now)) },
		});
		await click(full.fixture, '#eb_pay_open');
		expect(full.page.setOffAmount()).toBe(50_000);
		full.page.paidOn.set('2026-12-01');
		await full.page.setAgainst(bill());
		expect(setOff).toHaveBeenCalledWith('eb_1', expect.objectContaining({ amountINR: 50_000, date: '2026-12-01' }));
		expect(full.popups[0]?.close).toHaveBeenCalled();
		const down = await opened({ gateway: { prepayments: vi.fn(() => throwError(() => new Error('down'))) } });
		await click(down.fixture, '#eb_pay_open');
		expect(down.page.advanceHeld()).toBe(0);
	});
});

describe('the supplier’s credit and debit notes (H4)', () => {
	const noted = bill({
		lines: [bill().lines[0]!, { ...bill().lines[0]!, what: 'Maintenance', taxableINR: 2_000 }],
		creditNotes: [
			{
				id: 'cn_1',
				number: 'BP-CN-1',
				date: '2026-11-25',
				lines: [{ line: 1, taxableINR: 500 }],
				taxableINR: 500,
				cgstINR: 45,
				sgstINR: 45,
				igstINR: 0,
				blockedTaxINR: 0,
				totalINR: 590,
				journalVoucherId: 'jv_9',
			},
		],
		creditedINR: 590,
	} as never);

	it('owes the total less what was paid and credited, and lists the notes', async () => {
		const { fixture, page } = await opened({ bill: noted });
		expect(page.owed()).toBe(49_410);
		expect(page.lineLeft()).toEqual([50_000, 1_500]);
		expect(el(fixture, '#eb_credit_notes')?.textContent).toContain('BP-CN-1');
		expect(el(fixture, '#eb_debit_note')?.getAttribute('href')).toBe('/expense-bills/new?against=eb_1');
	});

	it('records their credit note on named lines, never more than is left of a line', async () => {
		const creditNote = vi.fn(() => of({ ...noted, creditedINR: 1_770, version: 4 }));
		const { fixture, page, notifier, popups } = await opened({ bill: noted, gateway: { creditNote } });
		await click(fixture, '#eb_credit_note_open');
		expect([page.cnDate(), page.cnTake()]).toEqual([page.today, ['', '']]);
		expect(page.cnReady()).toBe(false);
		page.cnNumber.set(' BP-CN-2 ');
		page.setTake(1, '1,500.01');
		expect(page.cnReady()).toBe(false);
		page.setTake(1, 'abc');
		page.setTake(0, '1000');
		expect(page.cnReady()).toBe(false);
		page.setTake(1, '1,000');
		expect(page.cnLines()).toEqual([
			{ line: 0, taxableINR: 1_000 },
			{ line: 1, taxableINR: 1_000 },
		]);
		expect(page.cnReady()).toBe(true);
		popups[0]?.view.detectChanges();
		(modal('#eb_cn_save') as HTMLButtonElement).click();
		await settle(fixture);
		expect(creditNote).toHaveBeenCalledWith('eb_1', {
			number: 'BP-CN-2',
			date: page.today,
			lines: [
				{ line: 0, taxableINR: 1_000 },
				{ line: 1, taxableINR: 1_000 },
			],
			version: 3,
		});
		expect(popups[0]?.close).toHaveBeenCalled();
		expect(notifier.showSuccess).toHaveBeenCalled();
	});

	it('takes nothing off before the bill is read, and offers no credit note on a reverse-charge bill', async () => {
		const empty = mount({ gateway: { get: vi.fn(() => of()) } });
		expect(empty.page.lineLeft()).toEqual([]);
		// Pay opens only on a bill that has been read.
		await empty.page.openPay({} as never);
		expect(empty.popups).toHaveLength(0);
		const plain = await opened();
		expect(plain.page.lineLeft()).toEqual([50_000]);
		// A row to take beyond the bill's lines can't be taken.
		plain.page.cnNumber.set('CN-9');
		plain.page.cnDate.set('2026-11-30');
		plain.page.cnTake.set(['', '5']);
		expect(plain.page.cnReady()).toBe(false);
		const abroad = await opened({ bill: bill({ reverseCharge: true } as never) });
		expect(el(abroad.fixture, '#eb_credit_note_open')).toBeNull();
	});

	it('starts their debit note as a new bill against the first, with its supplier and location', async () => {
		const first = bill({
			id: 'eb_first',
			supplierId: 'sup_wb',
			supplierName: 'Bose Properties',
			locationId: 'loc_b',
		});
		const { fixture, page, gateway } = await opened({
			id: '',
			against: 'eb_first',
			gateway: { get: vi.fn(() => of(first)) },
		});
		expect(gateway['get']).toHaveBeenCalledWith('eb_first');
		expect([page.againstBillId(), page.supplierId(), page.locationId()]).toEqual(['eb_first', 'sup_wb', 'loc_b']);
		expect(el(fixture, '#eb_against')).not.toBeNull();
		expect(page.write()).toMatchObject({ againstBillId: 'eb_first' });
		const gone = await opened({
			id: '',
			against: 'eb_gone',
			gateway: { get: vi.fn(() => throwError(() => new Error('404'))) },
		});
		expect(gone.page.supplierId()).toBe('');
		expect(gone.notifier.showError.mock.calls).toEqual([['eb_against_unread']]);
		// A supplier picked before the first bill is read stays.
		const slow = mount({ id: '', against: 'eb_first', gateway: { get: vi.fn(() => of(first)) } });
		slow.page.supplierId.set('sup_msg91');
		await settle(slow.fixture);
		expect(slow.page.supplierId()).toBe('sup_msg91');
	});
});
