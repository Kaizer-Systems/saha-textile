import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EntryView } from './entry-view';

import type { GstBillCredit } from '@saha-textile/contracts';

/**
 * A purchase entry's page (p10, p10b, x03), with each payment's own voucher (accounts brief D4, decision D5). The
 * template is left out here: these are the page's own decisions.
 */

const entry = (patch: Record<string, unknown> = {}) => ({
	id: 'pe_31',
	number: 'PE/26-27/00031',
	billNumber: 'NWC/2241',
	status: 'posted',
	paymentStatus: 'unpaid',
	postedAt: '2026-11-20T00:00:00.000Z',
	checkedAt: null,
	totals: { totalINR: 48_400 },
	paidINR: 8_400,
	warnings: [{ code: 'margin_floor', lineId: 'l2' }],
	acceptedWarnings: [
		{ code: 'margin_floor', lineId: 'l1' },
		{ code: 'other', lineId: 'l3' },
	],
	...patch,
});

interface Opened {
	componentInstance: { start: ReturnType<typeof vi.fn> };
	result: Promise<unknown>;
}

function setup(
	options: {
		id?: string | null;
		current?: Record<string, unknown> | null;
		results?: unknown[];
		voidError?: unknown;
		permissions?: string[];
		/** The bank or cash the payment names. */
		paidFrom?: string;
		/** What a GSTR-3B claimed on the entry; an error is a read that failed. */
		claimed?: GstBillCredit | Error;
	} = {},
) {
	const claimed = options.claimed ?? { claimedIn: null, taxINR: 0 };
	const claimedOn = vi.fn(() => (claimed instanceof Error ? throwError(() => claimed) : of(claimed)));
	const results = [...(options.results ?? [])];
	const opened: Opened[] = [];
	const modals = {
		open: vi.fn(() => {
			const next = results.shift();
			const popup: Opened = {
				componentInstance: { start: vi.fn() },
				result: next === 'dismissed' ? Promise.reject(new Error('dismissed')) : Promise.resolve(next ?? null),
			};
			opened.push(popup);
			return popup;
		}),
	};
	const router = { navigate: vi.fn() };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		entry: vi.fn(() => of(options.current === null ? null : entry(options.current ?? {}))),
		payments: vi.fn(() => of([{ id: 'pay_1', paidFromLedgerId: options.paidFrom ?? null }])),
		returnsForEntry: vi.fn(() => of([])),
		entryActivity: vi.fn(() => of([{ action: 'purchase.entry.post', actorName: 'Owner' }])),
		reversePayment: vi.fn(() => of({})),
		voidEntry: vi.fn(() => (options.voidError ? throwError(() => options.voidError) : of(entry()))),
	};
	const vouchers = {
		purchaseEntryVouchers: vi.fn(() => of([{ id: 'pv_6', number: 'PV/6', supplierPaymentId: 'pay_1' }])),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [EntryView, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: convertToParamMap(options.id === null ? {} : { id: 'pe_31' }) } },
			},
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: modals },
			{ provide: GstReturnsGateway, useValue: { claimedOn } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: SelfInvoicesGateway, useValue: vouchers },
			{
				provide: LedgerGateway,
				useValue: { chart: () => of({ groups: [], ledgers: [{ id: 'led_sbi', name: 'SBI current' }] }) },
			},
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['stock.cost', 'purchase_return.index']) },
			},
		],
	});
	TestBed.overrideComponent(EntryView, { set: { template: '' } });
	const fixture = TestBed.createComponent(EntryView);
	return { fixture, page: fixture.componentInstance, gateway, vouchers, router, notifier, opened };
}

describe('a purchase entry’s page', () => {
	it('reads the entry, its step, what is left, who posted it, and the lines under the margin floor', async () => {
		const { fixture, page } = setup();
		expect([page.entry(), page.step(), page.left(), page.postedBy(), page.lowMargin().size]).toEqual([
			null,
			0,
			0,
			null,
			0,
		]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.entry()).toBeTruthy());
		await vi.waitFor(() => expect(page.postedBy()).toBe('Owner'));
		expect([page.step(), page.left(), page.canSeeCost(), [...page.lowMargin()]]).toEqual([
			2,
			40_000,
			true,
			['l1', 'l2'],
		]);
		expect(page.t('x')).toContain('x');
		expect([typeof page.returnStatus, typeof page.returnWhy]).toEqual(['function', 'function']);
		const draft = setup({ current: { status: 'draft', warnings: undefined, acceptedWarnings: undefined } });
		draft.fixture.detectChanges();
		await vi.waitFor(() => expect(draft.page.entry()).toBeTruthy());
		expect([draft.page.step(), draft.page.left(), draft.page.lowMargin().size]).toEqual([0, 0, 0]);
		expect(setup({ id: null }).page.id()).toBe('');
	});

	it('says which stock counts had its goods already, by the piece or the metre, and without cost to who sees none', async () => {
		const row = (variantId: string, gainINR: number | null) => ({
			countId: 'sc_9',
			number: 'SC-9',
			day: '2026-12-10',
			variantId,
			units: 10,
			gainINR,
			countLayerId: 'lay_1',
			swapped: [],
		});
		const { fixture, page } = setup({
			current: {
				lines: [
					{ lineId: 'l1', variantId: 'v1', sku: 'TANT-1', soldBy: 'piece', unitCostINR: 1_200 },
					{ lineId: 'l2', variantId: 'v2', sku: 'LINEN-2', soldBy: 'metre', unitCostINR: 300 },
				],
				againstCounts: [row('v1', 9_000), row('v2', 250), row('v1', null), row('gone', 5)],
			},
		});
		expect(page.againstCounts()).toEqual([]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.entry()).toBeTruthy());
		expect(page.againstCounts().map((of) => [of.sku, of.soldBy, of.costINR, of.said])).toEqual([
			['TANT-1', 'piece', 1_200, 'pe_against_count'],
			['LINEN-2', 'metre', 300, 'pe_against_count_metres'],
			['TANT-1', 'piece', 1_200, 'pe_against_count_plain'],
			['', 'piece', null, 'pe_against_count'],
		]);
		const plain = setup();
		plain.fixture.detectChanges();
		await vi.waitFor(() => expect(plain.page.entry()).toBeTruthy());
		expect(plain.page.againstCounts()).toEqual([]);
	});

	it('reads the bank a payment names by its name, for a person who may read the paying accounts', async () => {
		const { fixture, page } = setup({ paidFrom: 'led_sbi', permissions: ['purchase.payment'] });
		page.tab.set('payments');
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.paidFrom.data()).toEqual({ led_sbi: 'SBI current' }));
	});

	it('lists each payment with its own voucher, and returns only with the right to see them', async () => {
		const { fixture, page, gateway, vouchers } = setup();
		expect(page.voucherOf().size).toBe(0);
		page.tab.set('payments');
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.voucherOf().get('pay_1')?.number).toBe('PV/6'));
		expect(vouchers.purchaseEntryVouchers).toHaveBeenCalledWith('pe_31');
		await vi.waitFor(() => expect(page.payments.data()).toEqual([{ id: 'pay_1', paidFromLedgerId: null }]));
		expect(page.paidFrom.data()).toBeUndefined();
		page.tab.set('returns');
		fixture.detectChanges();
		await vi.waitFor(() => expect(gateway.returnsForEntry).toHaveBeenCalledWith('pe_31'));
	});

	it('names the month a late entry’s input tax was claimed in', () => {
		expect(setup().page.monthWords('2027-01-31')).toBe('January 2027');
	});

	it('goes to edit, check, return and labels', () => {
		const { page, router } = setup();
		page.edit();
		page.check();
		page.returnToSupplier();
		page.labels();
		expect(router.navigate.mock.calls).toEqual([
			[['/purchase-entries', 'pe_31', 'edit']],
			[['/purchase-entries', 'pe_31', 'check']],
			[['/purchase-returns', 'create'], { queryParams: { entry: 'pe_31' } }],
			[['/purchase-entries', 'pe_31', 'labels']],
		]);
	});

	it('records a payment through the popup with what is left, and says so when saved', async () => {
		const none = setup();
		await none.page.recordPayment();
		expect(none.opened).toHaveLength(0);
		const { fixture, page, notifier, opened } = setup({ results: [{ id: 'pe_31' }, 'dismissed'] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.entry()).toBeTruthy());
		await page.recordPayment();
		expect(opened[0]?.componentInstance.start).toHaveBeenCalledWith([
			expect.objectContaining({ id: 'pe_31', number: 'PE/26-27/00031', leftINR: 40_000 }),
		]);
		expect(notifier.showSuccess).toHaveBeenCalledWith(expect.stringContaining('payment_saved'));
		await page.recordPayment();
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
		const unnumbered = setup({ current: { number: null } });
		unnumbered.fixture.detectChanges();
		await vi.waitFor(() => expect(unnumbered.page.entry()).toBeTruthy());
		await unnumbered.page.recordPayment();
		expect(unnumbered.opened[0]?.componentInstance.start).toHaveBeenCalledWith([
			expect.objectContaining({ number: '' }),
		]);
	});

	it('reverses a payment with a reason', async () => {
		const { page, gateway, notifier, opened } = setup({ results: [true, null] });
		await page.reversePayment({ id: 'pay_1', amountINR: 100 } as never);
		const ask = opened[0]?.componentInstance.start.mock.calls[0]?.[0] as {
			act: (reason: string) => Promise<unknown>;
		};
		await ask.act('Typed twice');
		expect(gateway.reversePayment).toHaveBeenCalledWith('pe_31', 'pay_1', 'Typed twice');
		expect(notifier.showSuccess).toHaveBeenCalledWith(expect.stringContaining('payment_reversed'));
		await page.reversePayment({ id: 'pay_2', amountINR: 1 } as never);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
	});

	it('voids an entry, or names the pieces that moved on and offers a return', async () => {
		const none = setup({ current: null });
		none.fixture.detectChanges();
		await none.page.voidEntry();
		expect(none.opened).toHaveLength(0);

		const voided = setup({ results: [entry()] });
		voided.fixture.detectChanges();
		await vi.waitFor(() => expect(voided.page.entry()).toBeTruthy());
		await voided.page.voidEntry();
		const ask = voided.opened[0]?.componentInstance.start.mock.calls[0]?.[0] as {
			act: (reason: string) => Promise<unknown>;
		};
		expect(await ask.act('Wrong bill')).toMatchObject({ id: 'pe_31' });
		expect(voided.notifier.showSuccess).toHaveBeenCalledWith(expect.stringContaining('entry_voided'));
		const unnumbered = setup({ current: { number: null }, results: [entry()] });
		unnumbered.fixture.detectChanges();
		await vi.waitFor(() => expect(unnumbered.page.entry()).toBeTruthy());
		await unnumbered.page.voidEntry();
		expect(unnumbered.opened[0]?.componentInstance.start).toHaveBeenCalledWith(
			expect.objectContaining({ params: { number: '' } }),
		);

		// The September return claimed its input tax: said before the entry is voided. A failed read says nothing.
		const asked = async (claimed: GstBillCredit | Error) => {
			const one = setup({ claimed, results: [null] });
			one.fixture.detectChanges();
			await vi.waitFor(() => expect(one.page.entry()).toBeTruthy());
			await one.page.voidEntry();
			return one.opened[0]?.componentInstance.start.mock.calls[0]?.[0] as { body: string; params: object };
		};
		expect(await asked({ claimedIn: '2026-09', taxINR: 1_800 })).toMatchObject({
			body: 'void_body_claimed',
			params: { month: 'September 2026', tax: '₹1,800' },
		});
		expect((await asked(new Error('down'))).body).toBe('void_body');

		const moved = {
			error: {
				error: { issues: [{ code: 'void_stock_moved', message: 'BAN-3 sold', path: ['void_stock_moved'] }] },
			},
		};
		const blocked = setup({ results: [{ blocked: [{ code: 'void_stock_moved' }] }, 'return'], voidError: moved });
		blocked.fixture.detectChanges();
		await vi.waitFor(() => expect(blocked.page.entry()).toBeTruthy());
		await blocked.page.voidEntry();
		const blockedAsk = blocked.opened[0]?.componentInstance.start.mock.calls[0]?.[0] as {
			act: (reason: string) => Promise<unknown>;
		};
		expect(await blockedAsk.act('x')).toEqual({ blocked: [expect.objectContaining({ code: 'void_stock_moved' })] });
		expect(blocked.opened[1]?.componentInstance.start).toHaveBeenCalled();
		expect(blocked.router.navigate).toHaveBeenCalledWith(['/purchase-returns', 'create'], {
			queryParams: { entry: 'pe_31' },
		});

		const stays = setup({ results: [{ blocked: [] }, 'dismissed', null], voidError: new Error('down') });
		stays.fixture.detectChanges();
		await vi.waitFor(() => expect(stays.page.entry()).toBeTruthy());
		await stays.page.voidEntry();
		expect(stays.router.navigate).not.toHaveBeenCalled();
		const stayAsk = stays.opened[0]?.componentInstance.start.mock.calls[0]?.[0] as {
			act: (reason: string) => Promise<unknown>;
		};
		await expect(stayAsk.act('x')).rejects.toThrow('down');
		await stays.page.voidEntry();
		expect(stays.notifier.showSuccess).not.toHaveBeenCalled();
	});
});
