import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined } from '@features/accounts/book-on';

import { ExpenseBillFormPage, NO_REVERSE_CHARGE } from './bill-form';

import type { ExpenseBill } from '@saha-textile/contracts';

/**
 * An expense bill's steps back and its late posting: a credit note or a set-off recorded wrongly is undone with a
 * reason, a bill whose month is shut is offered the first open day, and a line's reverse charge opens as it was saved.
 */

const line = (over: object = {}) => ({
	expenseLedgerId: 'rent',
	what: 'Shop rent',
	sac: '',
	taxableINR: 10_000,
	gstRatePct: 18,
	credit: 'claim',
	blockedClause: '',
	...over,
});
const bill = (over: object = {}) =>
	({
		id: 'eb_1',
		number: 'EB/26-27/000007',
		supplierId: 'sup_1',
		supplierName: 'Test Properties',
		billNumber: 'BP-77',
		billDate: '2026-11-20',
		locationId: 'loc_b',
		lines: [line()],
		note: '',
		status: 'posted',
		totalINR: 11_800,
		paidINR: 0,
		version: 3,
		...over,
	}) as unknown as ExpenseBill;

interface Ask {
	title: string;
	params?: Record<string, unknown>;
	act?: (reason: string) => Promise<unknown>;
}

async function open(
	options: {
		current?: ExpenseBill;
		gateway?: Record<string, unknown>;
		/** What a pop-up is answered: a reason is typed and confirmed, a question answered; null closes it. */
		answer?: string | boolean | null;
		unread?: boolean;
		permissions?: string[];
	} = {},
) {
	const asks: Ask[] = [];
	const refused: unknown[] = [];
	const gateway = {
		get: vi.fn(() => (options.unread ? throwError(() => new Error('down')) : of(options.current ?? bill()))),
		form: vi.fn(() => of({ locations: [], ledgers: [], prepaidLedgerId: null })),
		attachments: vi.fn(() => of([])),
		paymentVouchers: vi.fn(() => of([])),
		gstRates: vi.fn(() => of({ rates: [0, 5, 18] })),
		hsnRates: vi.fn(() => of({ entries: [] })),
		reverseChargeRules: vi.fn(() => of({ rules: [] })),
		update: vi.fn(() => of(bill({ status: 'draft', number: null, version: 4 }))),
		prepayments: vi.fn(() => of({ advanceHeldINR: 5_000 })),
		...options.gateway,
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const modals = {
		open: vi.fn(() => {
			let ask: Ask | undefined;
			const result = (async () => {
				await Promise.resolve();
				if (options.answer === null || options.answer === undefined) throw new Error('closed');
				if (typeof options.answer === 'boolean') return options.answer;
				try {
					return (await ask?.act?.(options.answer)) ?? true;
				} catch (error) {
					// The pop-up stays open with the refusal until it is closed.
					refused.push(error);
					throw error;
				}
			})();
			result.catch(() => undefined);
			return {
				componentInstance: {
					start: (given: Ask) => {
						ask = given;
						asks.push(given);
					},
				},
				result,
				close: vi.fn(),
			};
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap({ id: 'eb_1' })),
					queryParamMap: of(convertToParamMap({})),
					snapshot: { queryParamMap: convertToParamMap({}) },
				},
			},
			{ provide: ExpenseBillsGateway, useValue: gateway },
			{ provide: PurchasingGateway, useValue: { suppliers: vi.fn(() => of({ items: [], total: 0 })) } },
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of({ groups: [], ledgers: [] })) } },
			{
				provide: AssetsGateway,
				useValue: { categories: vi.fn(() => of({ categories: [], residualPercent: 5 })) },
			},
			{ provide: GstReturnsGateway, useValue: { claimedOn: vi.fn(() => of({ claimedIn: null, taxINR: 0 })) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: modals },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: object) => (params ? `${key} ${JSON.stringify(params)}` : key),
					getActiveLang: () => 'en',
				},
			},
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(
						options.permissions ?? [
							'accounts.index',
							'accounts.edit',
							'accounts.post',
							'expense_bill.create',
						],
					),
				},
			},
		],
	});
	TestBed.overrideComponent(ExpenseBillFormPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ExpenseBillFormPage);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 0));
		}
	};
	await settle();
	return { page: fixture.componentInstance, gateway, notifier, asks, refused };
}

describe('undoing what was recorded on a bill by mistake', () => {
	const note = { id: 'cn_1', number: 'BP-CN-1' };
	const setOff = { journalVoucherId: 'jv_9', amountINR: 5_000 };

	it('turns a supplier’s credit note round with the reason typed', async () => {
		const undoCreditNote = vi.fn(() => of(bill({ version: 4 })));
		const { page, notifier, asks } = await open({ gateway: { undoCreditNote }, answer: 'Entered twice' });
		await page.undoCreditNote(note);
		expect(asks[0]).toMatchObject({ title: 'undo_eb_note_title', params: { number: 'BP-CN-1' } });
		expect(undoCreditNote).toHaveBeenCalledWith('eb_1', 'cn_1', { reason: 'Entered twice', version: 3 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});

	it('gives an amount set against the advance back to the bill', async () => {
		const undoSetOff = vi.fn(() => of(bill({ version: 4 })));
		const { page, notifier, asks } = await open({ gateway: { undoSetOff }, answer: 'Wrong bill' });
		await page.undoSetOff(setOff);
		expect(asks[0]).toMatchObject({ title: 'undo_eb_set_off_title', params: { amount: page.inr(5_000) } });
		expect(undoSetOff).toHaveBeenCalledWith('eb_1', 'jv_9', { reason: 'Wrong bill', version: 3 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});

	it('changes nothing when the pop-up is closed, also after a refusal', async () => {
		const undoCreditNote = vi.fn(() => of(bill()));
		const undoSetOff = vi.fn(() => throwError(() => ({ error: { issues: [{ code: 'x', message: 'x' }] } })));
		const closed = await open({ gateway: { undoCreditNote, undoSetOff }, answer: null });
		await closed.page.undoCreditNote(note);
		await closed.page.undoSetOff(setOff);
		expect([undoCreditNote.mock.calls.length, undoSetOff.mock.calls.length]).toEqual([0, 0]);
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		const refused = await open({ gateway: { undoSetOff }, answer: 'Wrong bill' });
		await refused.page.undoSetOff(setOff);
		expect(refused.refused).toHaveLength(1);
		expect(refused.notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('asks nothing before the bill is read', async () => {
		const { page, asks } = await open({ unread: true, answer: 'Entered twice' });
		await page.undoCreditNote(note);
		await page.undoSetOff(setOff);
		expect(asks).toEqual([]);
	});
});

describe('posting a bill whose month is shut', () => {
	const shut = () =>
		throwError(() => ({
			error: {
				issues: [
					{
						code: 'voucher_problem:period_locked',
						message: 'voucher_problem:period_locked',
						params: { bookOn: '2026-12-01' },
					},
				],
			},
		}));
	const draft = bill({ status: 'draft', number: null });

	it('is posted on the first open day when that is accepted', async () => {
		const post = vi
			.fn((_id: string, _day?: string): unknown => of(bill({ version: 5 })))
			.mockReturnValueOnce(shut());
		const { page, notifier } = await open({ current: draft, gateway: { post }, answer: true });
		await page.post();
		expect(post.mock.calls).toEqual([['eb_1'], ['eb_1', '2026-12-01']]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('eb_posted {"number":"EB/26-27/000007"}');
		expect(page.busy()).toBe(false);
	});

	it('stays a draft, with no error, when that day is declined', async () => {
		const post = vi.fn(() => shut());
		const { page, notifier } = await open({ current: draft, gateway: { post }, answer: false });
		await page.post();
		expect(post).toHaveBeenCalledTimes(1);
		expect([notifier.showSuccess.mock.calls, notifier.showError.mock.calls]).toEqual([[], []]);
		expect([page.status(), page.busy()]).toEqual(['draft', false]);
	});

	it('says why a payment’s own month could not take it once its open day is declined', async () => {
		const { page } = await open();
		expect(page.problem(new BookOnDeclined('gst_filed'))).toBe('book_on_declined_gst_filed');
	});

	it('names the month its input tax was claimed in', async () => {
		const { page } = await open();
		expect(page.monthWords('2027-01-31')).toBe('January 2027');
	});
});

describe('a saved line’s reverse charge', () => {
	const lines = [
		line({ reverseCharge: { ruleKey: 'rent', reason: '' } }),
		line({ reverseCharge: { ruleKey: null, reason: 'Paid to a registered agent' } }),
	];

	it('opens on the rule picked, whose rate is the rule’s and not the supplier’s, or on why there is none', async () => {
		const { page } = await open({ current: bill({ status: 'draft', number: null, lines }) });
		expect(page.lines().map((l) => [l.gstRatePct, l.reverseCharge])).toEqual([
			[0, { pick: 'rent', reason: '' }],
			[18, { pick: NO_REVERSE_CHARGE, reason: 'Paid to a registered agent' }],
		]);
		// GST the supplier charged leaves nothing for us to pay; a rate of 0% leaves the pick as it is.
		page.setRate(0, 0);
		expect(page.lines()[0]?.reverseCharge).toEqual({ pick: 'rent', reason: '' });
		page.setRate(0, 5);
		expect([page.lines()[0]?.gstRatePct, page.lines()[0]?.reverseCharge]).toEqual([5, undefined]);
	});

	it('keeps the rate it was posted at on a posted bill', async () => {
		const { page } = await open({ current: bill({ lines }) });
		expect(page.lines().map((l) => l.gstRatePct)).toEqual([18, 18]);
	});
});

describe('an advance held for the supplier', () => {
	it('is offered in Pay only to someone who may set a bill against it', async () => {
		const may = await open({ permissions: ['accounts.index', 'accounts.edit', 'purchase.payment'] });
		await may.page.openPay({} as never);
		expect([may.page.advanceHeld(), may.gateway.prepayments.mock.calls.length]).toEqual([5_000, 1]);
		const mayNot = await open({ permissions: ['accounts.index', 'purchase.payment'] });
		await mayNot.page.openPay({} as never);
		expect([mayNot.page.advanceHeld(), mayNot.gateway.prepayments.mock.calls.length]).toEqual([0, 0]);
	});
});
