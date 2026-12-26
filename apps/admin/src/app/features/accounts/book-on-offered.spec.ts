// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { TdsGateway } from '@core/accounts/tds.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { CashSheetPage } from '@features/cash/cash-sheet-page';

import { BankTransferPopup } from './banks/transfer-popup';
import { Gstr1Page } from './gst/gstr1-page';
import { Gstr3bPage } from './gst/gstr3b-page';
import { TdsPayablePage } from './tds-payable-page';

/**
 * Money that moved in a shut month, on the five screens that record it: "Book it on 1 Dec 2026?" is asked, and the same
 * request goes again with that day once it is accepted. Declined, nothing goes and the screen says why the entry's own
 * month can't take it.
 */

/** November is locked; December's first day is the first one the books still take. */
const SHUT = {
	error: {
		issues: [
			{
				code: 'voucher_problem:period_locked',
				message: 'voucher_problem:period_locked',
				params: { bookOn: '2026-12-01' },
			},
		],
	},
};

/** The step's request: refused the first time, taken the second. */
const sending = () => vi.fn((..._sent: unknown[]) => of({})).mockReturnValueOnce(throwError(() => SHUT) as never);

function mount<T>(component: Type<T>, answer: boolean, gateways: { provide: unknown; useValue: unknown }[], id = '') {
	const start = vi.fn();
	const close = vi.fn();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
			{ provide: BanksGateway, useValue: { list: () => of({ items: [] }) } },
			{ provide: AuthStore, useValue: { permissions: () => ['cash.manage'], administrator: () => false } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id })) } },
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, getActiveLang: () => 'en' },
			},
			{
				provide: NgbModal,
				useValue: { open: () => ({ componentInstance: { start }, result: Promise.resolve(answer) }) },
			},
			...gateways,
		],
	});
	TestBed.overrideComponent(component, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(component).componentInstance;
	return { page, start, close, notifier };
}

/** A screen filled in: its step, where the request's body stands in the call, and what it shows a person. */
type Screen = (answer: boolean) => Promise<{
	press: () => Promise<unknown>;
	sent: () => unknown[];
	start: ReturnType<typeof vi.fn>;
	said: () => unknown;
	done: () => boolean;
}>;

const DRAFT = { id: 'gsr_1', version: 4 } as never;
const PAID = { bankAccountId: 'b1', paidOn: '2026-11-20', challan: 'CPIN26110099', version: 4 };
const DECLINED = 'book_on_declined_period_locked';

const SCREENS: [string, Record<string, unknown>, Screen][] = [
	[
		'Transfer between bank accounts',
		{ fromId: 'b1', toId: 'b2', amountPaise: 5_000, date: '2026-11-20' },
		async (answer) => {
			const transfer = sending();
			const { page, start, close } = mount(BankTransferPopup, answer, [
				{ provide: BanksGateway, useValue: { transfer } },
			]);
			page.fromId.set('b1');
			page.toId.set('b2');
			page.amount.set(50);
			page.date.set('2026-11-20');
			return {
				press: () => page.transfer(),
				sent: () => transfer.mock.calls.map(([body]) => body),
				start,
				said: () => page.problem(),
				done: () => close.mock.calls.length > 0,
			};
		},
	],
	[
		'GSTR-3B › Post the set-off',
		PAID,
		async (answer) => {
			const postSetOff = sending();
			const { page, start, notifier } = mount(Gstr3bPage, answer, [
				{ provide: GstReturnsGateway, useValue: { postSetOff } },
			]);
			page.payFrom.set('b1');
			page.paidOn.set('2026-11-20');
			page.challan.set('CPIN26110099');
			return {
				press: () => page.postSetOff(DRAFT),
				sent: () => postSetOff.mock.calls.map(([, body]) => body),
				start,
				said: () => notifier.showError.mock.calls[0]?.[0] ?? null,
				done: () => notifier.showSuccess.mock.calls.length > 0,
			};
		},
	],
	[
		'PMT-06 and CMP-08 › Post the payment',
		PAID,
		async (answer) => {
			const postSetOff = sending();
			const { page, start, notifier } = mount(Gstr1Page, answer, [
				{ provide: GstReturnsGateway, useValue: { postSetOff } },
			]);
			page.payFrom.set('b1');
			page.paidOn.set('2026-11-20');
			page.challan.set('CPIN26110099');
			return {
				press: () => page.pay(DRAFT),
				sent: () => postSetOff.mock.calls.map(([, body]) => body),
				start,
				said: () => notifier.showError.mock.calls[0]?.[0] ?? null,
				done: () => notifier.showSuccess.mock.calls.length > 0,
			};
		},
	],
	[
		'TDS payable › Record challan',
		{ month: '2026-10', code: '194C', line: null, payee: null, amountINR: 1_500, paidOn: '2026-11-20' },
		async (answer) => {
			const challan = sending();
			const none = () => of([]);
			const { page, start, notifier } = mount(TdsPayablePage, answer, [
				{
					provide: TdsGateway,
					useValue: {
						challan,
						payable: none,
						quarters: none,
						quarter: none,
						receivables: none,
						interestRates: none,
					},
				},
			]);
			page.challan.set({
				row: { month: '2026-10', code: '194C', payee: null } as never,
				amount: '1500',
				interest: '',
				paidOn: '2026-11-20',
				cin: '0510308 20112026 00007',
				bank: 'led_hdfc',
			});
			return {
				press: () => page.record(),
				sent: () => challan.mock.calls.map(([body]) => body),
				start,
				said: () => notifier.showError.mock.calls[0]?.[0] ?? null,
				done: () => notifier.showSuccess.mock.calls.length > 0,
			};
		},
	],
	[
		'Cash sheet › Settle the difference',
		{ how: 'banked_not_recorded', bankLedgerId: 'led_hdfc', depositDate: '2026-11-20', version: 3 },
		async (answer) => {
			const settle = sending();
			const sheet = {
				sheet: { id: 'cs_1', version: 3, date: '2026-11-20', status: 'difference', differencePaise: -30_000 },
				leftPaise: -30_000,
			};
			const { page, start, notifier } = mount(
				CashSheetPage,
				answer,
				[{ provide: CashGateway, useValue: { settle, sheet: () => of(sheet), choices: () => of({}) } }],
				'cs_1',
			);
			await vi.waitFor(() => expect(page.waiting()).toBe(true));
			page.pick('banked_not_recorded');
			page.bankLedgerId.set('led_hdfc');
			return {
				press: () => page.resolve(),
				sent: () => settle.mock.calls.map(([, body]) => body),
				start,
				said: () => notifier.showError.mock.calls[0]?.[0] ?? null,
				done: () => notifier.showSuccess.mock.calls.length > 0,
			};
		},
	],
];

describe.each(SCREENS)('%s, for a day in a shut month', (_name, write, screen) => {
	it('asks for the first open day and sends the same again with it: its own day stays', async () => {
		const s = await screen(true);
		await s.press();
		expect(s.start).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'book_on_title', body: 'book_on_body_period_locked' }),
		);
		const [first, second] = s.sent();
		expect(first).toMatchObject(write);
		expect(first).not.toHaveProperty('bookOn');
		expect(second).toEqual({ ...(first as object), bookOn: '2026-12-01' });
		expect([s.sent().length, s.said(), s.done()]).toEqual([2, null, true]);
	});

	it('sends nothing more when that day is declined, and says why its own month can’t take it', async () => {
		const s = await screen(false);
		await s.press();
		expect([s.sent().length, s.said(), s.done()]).toEqual([1, DECLINED, false]);
	});
});

it('sends each of these quietly: no "That month is locked." stands beside the question about the open day', () => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	const write = {} as never;
	TestBed.inject(BanksGateway).transfer(write).subscribe();
	TestBed.inject(GstReturnsGateway).postSetOff('gsr_1', write).subscribe();
	TestBed.inject(TdsGateway).challan(write).subscribe();
	TestBed.inject(CashGateway).settle('cs_1', write).subscribe();
	const sent = TestBed.inject(HttpTestingController).match(() => true);
	expect(sent.map(({ request }) => [request.url.split('/admin/')[1], request.context.get(QUIET_ERRORS)])).toEqual([
		['accounts/banks/transfer', true],
		['accounts/gst/returns/gsr_1/set-off', true],
		['accounts/tds/challans', true],
		['cash/sheets/cs_1/settle', true],
	]);
});
