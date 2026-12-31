// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { DAY_REFUSED_SAID, dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { SelfInvoicePage } from './self-invoice-page';

/** The words the admin ships for a refusal; every other key comes back as itself. */
const REFUSED = shippedWords('en', /^(si|pur)_problem_/);

/** D3: an issued self-invoice, paid with a payment voucher. */

const invoice = (patch: Record<string, unknown> = {}) => ({
	id: 'si_1',
	number: 'SI/26-27/000002',
	status: 'issued',
	version: 1,
	supplierName: 'Bose Properties',
	rule: { name: 'Rent of the shop', code: '997212', templateCode: 'RS-RCM', templateVersion: 1 },
	forMonth: '2026-11',
	receivedOn: '2026-11-01',
	date: '2026-11-21',
	taxableINR: 60_000,
	taxINR: 10_800,
	paidINR: 0,
	late: false,
	cancelReason: null,
	attachments: [{ assetId: 'a1', name: 'invoice.pdf' }],
	...patch,
});

function setup(
	options: {
		current?: Record<string, unknown>;
		fail?: string | null;
		/** What a refusal names with it: a shut month's first open day. */
		failParams?: object;
		permissions?: string[];
		banks?: number;
		cancelResult?: unknown;
		id?: string | null;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const opened: unknown[] = [];
	const asked: { start: ReturnType<typeof vi.fn> } = { start: vi.fn() };
	const issues = options.failParams && [{ code: options.fail, message: options.fail, params: options.failParams }];
	const fail = () => throwError(() => ({ error: { error: { message: options.fail, issues } } }));
	const gateway = {
		get: () => of(invoice(options.current)),
		log: () =>
			of([
				{
					at: '2026-11-21T08:35:00.000Z',
					who: 'Owner',
					role: null,
					action: 'selfInvoice.issue',
					diffs: [],
					metadata: { number: 'SI/26-27/000002', late: false },
				},
			]),
		paymentVouchers: () =>
			of([
				{
					id: 'pv_1',
					number: 'PV/26-27/000007',
					date: '2026-11-21',
					mode: 'cash',
					reference: null,
					amountINR: 60_000,
				},
			]),
		pdf: vi.fn(() => of(new Blob(['%PDF']))),
		// Revision 10, H6: the files kept with it.
		attachments: vi.fn(() => of([{ assetId: 'a1', name: 'invoice.pdf', url: 'https://cdn/a1.pdf' }])),
		attach: vi.fn(() => of(invoice())),
		pay: vi.fn(() => (options.fail ? fail() : of({ invoice: invoice(), voucher: { number: 'PV/26-27/000007' } }))),
		cancel: vi.fn(() => (options.fail ? fail() : of(invoice({ status: 'cancelled' })))),
	};
	const banks = Array.from({ length: options.banks ?? 2 }, (_, i) => ({
		id: `led_${i}`,
		name: `Bank ${i}`,
		groupId: 'g_bank',
		active: true,
	}));
	const chart = vi.fn(() =>
		of({ groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }], ledgers: banks }),
	);
	const modals = {
		open: vi.fn((t: unknown) => {
			opened.push(t);
			return typeof t === 'function'
				? {
						componentInstance: asked,
						result:
							options.cancelResult === 'dismissed'
								? Promise.reject(new Error('dismissed'))
								: Promise.resolve(options.cancelResult ?? null),
					}
				: { close: () => undefined };
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SelfInvoicePage,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id === null ? {} : { id: 'si_1' })) },
			},
			{ provide: SelfInvoicesGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['purchase.payment', 'accounts.post']) },
			},
		],
	});
	const fixture = TestBed.createComponent(SelfInvoicePage);
	return { fixture, page: fixture.componentInstance, gateway, chart, notifier, opened, asked };
}

/** Whatever language a case spoke, the next one reads dates in English. */
afterEach(() => setDateLanguage('en'));

describe('an issued self-invoice (D3)', () => {
	it('says why the payment’s own month could not take it when the first open day offered is declined', async () => {
		const { page, gateway, notifier } = setup({
			fail: 'voucher_problem:period_locked',
			failParams: { bookOn: '2026-12-01' },
			cancelResult: 'dismissed',
		});
		page.setAmount('60,000');
		await page.pay(invoice() as never);
		expect(gateway.pay).toHaveBeenCalledTimes(1);
		expect(notifier.showError).toHaveBeenCalledWith(expect.stringContaining('book_on_declined_period_locked'));
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect(page.monthWords('2026-11')).toBe('November 2026');
	});

	it('shows the day it was made on, what is owed, and offers Pay and Cancel to the right people', async () => {
		const { fixture, page } = setup();
		expect([page.madeOnDay(), page.owed(), page.canPay(), page.canCancel(), page.history()]).toEqual([
			0,
			0,
			false,
			false,
			[],
		]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.invoice.data()).toBeTruthy());
		await vi.waitFor(() => expect(page.history()).toHaveLength(1));
		expect([page.madeOnDay(), page.owed(), page.canPay(), page.canCancel()]).toEqual([20, 60_000, true, true]);
		expect([page.day('2026-11-21'), page.monthName('2026-11')]).toEqual(['21 Nov 2026', 'November 2026']);
		for (const options of [
			{ current: { paidINR: 60_000 } },
			{ permissions: [] },
			{ current: { status: 'cancelled', date: null } },
		]) {
			const other = setup(options);
			other.fixture.detectChanges();
			await vi.waitFor(() => expect(other.page.invoice.data()).toBeTruthy());
			expect([other.page.canPay(), other.page.canCancel()]).toEqual([false, false]);
		}
		expect(setup({ id: null }).page.id()).toBe('');
	});

	it('lists a set-off with the business’s customer account among its payments, one undone with its reason', async () => {
		const share = { date: '2026-11-25', amountINR: 400 };
		const { fixture, page } = setup({
			current: {
				supplierId: 'sup_1',
				businessSetOffs: [
					{ ...share, setOffId: 'so_1', number: 'JV/1' },
					{ ...share, setOffId: 'so_2', number: 'JV/2', undone: { on: '2026-11-26', reason: 'Wrong day' } },
				],
			},
		});
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.invoice.data()).toBeTruthy());
		fixture.detectChanges();
		const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tr')].filter((line) =>
			line.textContent?.includes('JV/'),
		);
		expect(rows.map((line) => line.querySelector('a')?.getAttribute('href'))).toEqual([
			'/businesses/sup_1',
			'/businesses/sup_1',
		]);
		expect(rows.map((line) => line.classList.contains('text-muted'))).toEqual([false, true]);
		expect(rows[0]?.textContent).toContain('biz_entry_setOff');
		expect(rows[1]?.textContent).toContain('payment_reversed_on');
	});

	it('opens a draft in the D2 form', async () => {
		const { fixture } = setup({ current: { status: 'draft', number: null, date: null } });
		const router = TestBed.inject(Router);
		const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
		fixture.detectChanges();
		await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['/accounts/self-invoices', 'si_1', 'edit']));
	});

	it('pays with a voucher: from the chosen bank when there are several, cash from the cash ledger', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		vi.spyOn(window, 'open').mockReturnValue(null);
		const { fixture, page, gateway, chart, notifier, opened } = setup();
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.owed()).toBe(60_000));
		await page.print();
		expect(gateway.pdf).toHaveBeenCalledWith('si_1');
		await page.openPay('pay' as never);
		await page.openPay('pay' as never);
		expect([opened, chart.mock.calls.length, page.amount()]).toEqual([['pay', 'pay'], 1, '60000']);
		expect([page.choosesFrom(), page.canConfirm(), page.settles()]).toEqual([true, false, true]);
		page.paidOn.set('2026-11-28');
		// Several banks and none of them picked: it waits for one.
		expect(page.canConfirm()).toBe(false);
		page.paidFrom.set('led_1');
		page.reference.set(' NEFT 7712 ');
		expect(page.canConfirm()).toBe(true);
		await page.pay(page.invoice.data() as never);
		expect(gateway.pay).toHaveBeenCalledWith('si_1', {
			amountINR: 60_000,
			paidOn: '2026-11-28',
			mode: 'bank_transfer',
			reference: 'NEFT 7712',
			paidFromLedgerId: 'led_1',
			version: 1,
			tds: null,
			cashOverLimit: null,
			bookOn: null,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith(expect.stringContaining('si_paid_done'));
		page.mode.set('cash');
		page.reference.set('');
		page.amount.set('100');
		expect([page.choosesFrom(), page.settles(), page.canConfirm()]).toEqual([false, false, true]);
		await page.pay(page.invoice.data() as never);
		expect(gateway.pay).toHaveBeenLastCalledWith(
			'si_1',
			expect.objectContaining({ reference: null, paidFromLedgerId: null }),
		);
		for (const amount of ['abc', '0', '70000']) {
			page.amount.set(amount);
			expect(page.canConfirm()).toBe(false);
		}
		page.amount.set('abc');
		expect(page.settles()).toBe(false);
	});

	it('keeps the supplier’s files with it, read-only once cancelled (revision 10, H6)', async () => {
		const { fixture, page, gateway } = setup();
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.files.data()).toHaveLength(1));
		fixture.detectChanges();
		const element = fixture.nativeElement as HTMLElement;
		expect(element.querySelector('app-attachments-box a[href="https://cdn/a1.pdf"]')?.textContent).toContain(
			'invoice.pdf',
		);
		expect(element.querySelector('#si_attach')).not.toBeNull();
		await page.keepFiles(invoice() as never, [{ assetId: 'a2', name: 'bill.jpg' }]);
		expect(gateway.attach).toHaveBeenCalledWith('si_1', {
			attachments: [{ assetId: 'a2', name: 'bill.jpg' }],
			version: 1,
		});
		const cancelled = setup({ current: { status: 'cancelled' } });
		cancelled.fixture.detectChanges();
		await vi.waitFor(() => expect(cancelled.page.files.data()).toHaveLength(1));
		cancelled.fixture.detectChanges();
		expect((cancelled.fixture.nativeElement as HTMLElement).querySelector('#si_attach')).toBeNull();
	});

	it('keeps the files it has when another is added before their links are read, or without them', async () => {
		const added = [{ assetId: 'a2', name: 'bill.jpg', versionId: null, thumbnailUrl: null }];
		const { fixture, gateway } = setup({ cancelResult: added });
		gateway.attachments.mockImplementation(() => throwError(() => new Error('unread')) as never);
		const element = fixture.nativeElement as HTMLElement;
		fixture.detectChanges();
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(element.querySelector('app-attachments-box')?.textContent).toContain('invoice.pdf');
		});
		element.querySelector<HTMLElement>('#si_attach')?.click();
		await vi.waitFor(() =>
			expect(gateway.attach).toHaveBeenCalledWith('si_1', {
				attachments: [
					{ assetId: 'a1', name: 'invoice.pdf' },
					{ assetId: 'a2', name: 'bill.jpg' },
				],
				version: 1,
			}),
		);
	});

	it('says why a payment was refused, in words when it knows the refusal', async () => {
		for (const [fail, shown] of [
			['self_invoice_changed', REFUSED['si_problem_self_invoice_changed']],
			['Network down', 'Network down'],
		]) {
			const { page, notifier } = setup({ fail });
			await page.pay(invoice() as never);
			expect(notifier.showError).toHaveBeenCalledWith(shown);
			expect(page.busy()).toBe(false);
		}
	});

	it.each(['en', 'bn'] as const)('says why a payment’s day is refused, and which days work, in %s', async (lang) => {
		const { page, gateway, notifier } = setup();
		const words = speak(lang);
		gateway.pay.mockReturnValue(
			throwError(() => dayRefused('selfInvoicePayment.paidOn', 'paid_in_future')) as never,
		);
		await page.pay(invoice() as never);
		expect(notifier.showError).toHaveBeenCalledWith(
			`${words['date_field_selfInvoicePayment_paidOn']} ${DAY_REFUSED_SAID[lang]}`,
		);
	});

	it('cancels through the reason popup, with the refusal in words', async () => {
		const { page, gateway, asked } = setup({ cancelResult: invoice({ status: 'cancelled' }) });
		await page.cancel(invoice() as never);
		const ask = asked.start.mock.calls[0]?.[0] as { act: (reason: string) => Promise<unknown> };
		await ask.act('Typed twice');
		expect(gateway.cancel).toHaveBeenCalledWith('si_1', { reason: 'Typed twice', version: 1 });
		await setup({ cancelResult: 'dismissed' }).page.cancel(invoice() as never);
		const refused = setup({ fail: 'only_super_admin' });
		await refused.page.cancel(invoice() as never);
		const refusedAsk = refused.asked.start.mock.calls[0]?.[0] as { act: (reason: string) => Promise<unknown> };
		await expect(refusedAsk.act('x')).rejects.toMatchObject({
			error: { message: REFUSED['si_problem_only_super_admin'] },
		});
	});
});
