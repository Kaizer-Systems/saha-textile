import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CashGateway } from '@core/cash/cash.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { CashClaimPage } from './claim-page';
import { CashPettyPopup } from './petty-popup';

/** Rules of cash paid out: a claim waiting for its salary, cash above the day's limit, and a bill's GST credit. */

const h = vi.hoisted(() => ({ revealed: vi.fn(), why: null as string | null }));
vi.mock('@shared/utils/reveal-opened', async (original) => ({
	...(await original<typeof import('@shared/utils/reveal-opened')>()),
	revealOpened: (...args: unknown[]) => h.revealed(...args),
}));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askReason: async (_modals: unknown, ask: { act: (reason: string) => Promise<unknown> }) =>
		h.why === null ? null : ask.act(h.why),
}));

async function open<T>(type: Type<T>, gateway: object) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CashGateway, useValue: gateway },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'ec_1' })) } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 0));
		}
	};
	await settle();
	return { c: fixture.componentInstance, modal, notifier, settle };
}

beforeEach(() => {
	h.revealed.mockClear();
	h.why = null;
});

describe('an expense claim approved to go with a salary', () => {
	const page = (claim: object) =>
		open(CashClaimPage, {
			claim: () => of({ id: 'ec_1', staffUserId: 'u_2', locationId: 'loc_1', version: 3, ...claim }),
			choices: () => of({ manager: true, userId: 'u_1', superAdmin: false, boxes: [] }),
			decide: vi.fn(() => of({})),
		});

	it('can still be paid from petty cash or by bank until a payroll takes it', async () => {
		const { c } = await page({ status: 'approved', payBack: 'salary', payrollRunId: null });
		expect([c.waitsForPay(), c.canPayNow(), c.canDecide()]).toEqual([true, true, false]);
		expect([c.ways(), c.how()]).toEqual([['petty', 'bank'], 'salary']);
		// Salary is how it waits already, so it is not an answer again.
		expect(c.ready()).toBe(false);
		c.payBack.set('petty');
		c.boxId.set('box_1');
		expect(c.ready()).toBe(true);
		const taken = await page({ status: 'approved', payBack: 'salary', payrollRunId: 'run_1' });
		expect([taken.c.waitsForPay(), taken.c.ways()]).toEqual([false, ['petty', 'salary', 'bank']]);
		const byBank = await page({ status: 'approved', payBack: 'bank', payrollRunId: null });
		expect([byBank.c.waitsForPay(), byBank.c.canPayNow()]).toEqual([false, false]);
	});

	it('names how cash above the day’s limit was answered', async () => {
		const { c } = await page({ status: 'waiting', payBack: null });
		expect(c.overLimitText({ cashOverLimit: null } as never)).toBe('');
		expect(c.overLimitText({ cashOverLimit: { exception: { name: 'Bank strike' } } } as never)).toBe(
			'cash_over_limit_kept(Bank strike)',
		);
		expect(c.overLimitText({ cashOverLimit: { exception: null } } as never)).toBe(
			'cash_over_limit_kept(cash_not_deductible)',
		);
	});

	it('opens the reason card into view, and closes it', async () => {
		const { c } = await page({ status: 'waiting', payBack: null });
		c.toggleReject();
		expect(c.rejecting()).toBe(true);
		expect(h.revealed).toHaveBeenCalledWith(document, 'claim_reason');
		c.toggleReject();
		expect(c.rejecting()).toBe(false);
	});
});

describe('the GST of a petty bill', () => {
	const CHECKS = {
		sheetOpen: true,
		withinLimit: true,
		billNeeded: false,
		limitPaise: null,
		paidTodayPaise: 0,
		openedAt: null,
		billOverPaise: null,
		gstRates: [5, 18],
		creditBlocked: 'food' as string | null,
	};
	async function popup(checks: object = {}, pay = vi.fn((_write: unknown) => of({ id: 'pc_1' }) as never)) {
		const pettyCheck = vi.fn((..._args: unknown[]) => of({ ...CHECKS, ...checks }));
		const made = await open(CashPettyPopup, { pettyCheck, pay });
		const { c } = made;
		expect(c.rates()).toEqual([]);
		c.use({ box: { id: 'box_1' } as never, heads: [{ id: 'led_1', name: 'Tea' }], today: '2026-11-23' });
		c.head.set('led_1');
		c.amount.set('100');
		c.paidTo.set('Test Tea Stall');
		c.whatFor.set('Tea');
		await made.settle();
		return { ...made, pettyCheck, pay };
	}
	const bill = (c: CashPettyPopup) => {
		c.gstOn.set(true);
		c.gstin.set('19AAAAA0000A1Z5');
		c.billNumber.set('T/1');
		c.setRate('5');
	};

	it('asks by head and bill date, and claims nothing until the bill names our GSTIN', async () => {
		const { c, settle, pettyCheck } = await popup();
		expect([c.rates(), c.blocked(), c.credit()]).toEqual([[5, 18], null, 'blocked']);
		expect(pettyCheck).toHaveBeenLastCalledWith('box_1', 'Test Tea Stall', 10_000, {});
		bill(c);
		await settle();
		expect(pettyCheck).toHaveBeenLastCalledWith('box_1', 'Test Tea Stall', 10_000, {
			headLedgerId: 'led_1',
			billDate: '2026-11-23',
		});
		expect([c.blocked(), c.credit(), c.reasonNeeded()]).toEqual(['food', 'blocked', false]);
	});

	it('of a head usually blocked is claimed only with the person’s reason', async () => {
		const { c, settle, pay } = await popup();
		bill(c);
		c.showsOurGstin.set(true);
		await settle();
		expect([c.credit(), c.ready()]).toEqual(['blocked', true]);
		c.setCredit('claim');
		expect([c.credit(), c.reasonNeeded(), c.ready()]).toEqual(['claim', true, false]);
		c.reason.set(' Resold to customers ');
		expect(c.ready()).toBe(true);
		await c.pay();
		expect(pay.mock.calls[0]?.[0]).toMatchObject({
			gst: { credit: 'claim', creditReason: 'Resold to customers', showsOurGstin: true },
		});
		c.setRate('');
		expect([c.rate(), c.ready()]).toEqual([null, false]);
	});

	it('of any other head is claimed as it is', async () => {
		const { c, settle } = await popup({ creditBlocked: null });
		bill(c);
		c.showsOurGstin.set(true);
		await settle();
		expect([c.blocked(), c.credit(), c.reasonNeeded()]).toEqual([null, 'claim', false]);
	});

	it('is not paid when the question about the same payment is closed, and is with its reason', async () => {
		const same = { error: { error: { issues: [{ code: 'petty_same_payment', params: { number: 'PC/1' } }] } } };
		const pay = vi.fn((write: unknown) =>
			(write as { sameAgainReason?: string }).sameAgainReason
				? (of({ id: 'pc_2' }) as never)
				: (throwError(() => same) as never),
		);
		const { c, modal } = await popup({}, pay);
		await c.pay();
		expect([modal.close.mock.calls.length, c.problem(), c.busy()]).toEqual([0, null, false]);
		h.why = 'A second round';
		await c.pay();
		expect(modal.close).toHaveBeenCalledExactlyOnceWith({ id: 'pc_2' });
	});
});
