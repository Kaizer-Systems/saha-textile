import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { yearOf } from './employees-page';
import { PayrollRunPage } from './payroll-run-page';

import type { UndoAsk } from '@features/accounts/document-undo';

/** Taking a posted run or a bonus payment back, a draft gone out of date, and wages paid in cash above the limit. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const asha = {
	employeeId: 'e1',
	name: 'Asha Das',
	locationId: 'l1',
	stateCode: '19',
	paidDays: 30,
	grossPaise: 32_000_00,
	pfEmployeePaise: 1_920_00,
	esiEmployeePaise: 0,
	ptPaise: 200_00,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 29_880_00,
};
const run = (over: Record<string, unknown> = {}) => ({
	month: '2026-11',
	status: 'posted',
	rows: [asha],
	version: 7,
	voucherId: 'jv1',
	payVoucherId: null,
	...over,
});
const PAYMENT = { paymentId: 'bonus-form-1', paidOn: '2027-04-07', people: 1, paise: 7_000_00, voucherId: 'bv1' };
const BONUS = {
	year: '2026-27',
	ratePct: 8.33,
	rows: [{ employeeId: 'e1', name: 'Asha Das', providedPaise: 0, duePaise: 0, paidPaise: 7_000_00, restPaise: 0 }],
	providedPaise: 7_000_00,
	duePaise: 7_000_00,
	paidPaise: 7_000_00,
	restPaise: 0,
	lastMonthOpen: null,
	toPay: false,
	payments: [PAYMENT],
};
const CHART = {
	groups: [{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null }],
	ledgers: [{ id: 'cash', name: 'Cash', groupId: 'g_cash', active: true }],
};

interface Options {
	gateway?: Record<string, unknown>;
	/** What the person does in the pop-up: gets what it asked and gives its result (null: closed). */
	answer?: (ask: UndoAsk) => unknown;
	words?: Record<string, string>;
}

/** The page of November 2026's run, its one pop-up answered by the case. */
async function opened(current: ReturnType<typeof run>, options: Options = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const asked: UndoAsk[] = [];
	const gateway = {
		run: vi.fn(() => of(current)),
		attendance: vi.fn(() => of({ lockedAt: '2026-12-01T05:30:00.000Z' })),
		rules: vi.fn(() => of([])),
		bonusYear: vi.fn(() => of(BONUS)),
		undoPosting: vi.fn(() => of({ ...current, status: 'approved' })),
		undoBonus: vi.fn(() => of({ ...BONUS, payments: [] })),
		...options.gateway,
	};
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const open = vi.fn(() => {
		let answered: (value: unknown) => void = () => undefined;
		const result = new Promise((resolve) => (answered = resolve));
		return {
			result,
			componentInstance: {
				start: (ask: UndoAsk) => {
					asked.push(ask);
					answered(options.answer?.(ask) ?? null);
				},
			},
		};
	});
	TestBed.configureTestingModule({
		imports: [
			PayrollRunPage,
			TranslocoTestingModule.forRoot({
				langs: { en: options.words ?? {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: PayrollGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(CHART)) } },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['payroll.index', 'payroll.edit', 'payroll.approve', 'payroll.post']) },
			},
			{ provide: NgbModal, useValue: { open } },
		],
	});
	const fixture = TestBed.createComponent(PayrollRunPage);
	const page = fixture.componentInstance;
	page.month.set('2026-11');
	fixture.detectChanges();
	await settle(fixture);
	invalidate.mockClear();
	return { fixture, page, gateway, notifier, invalidate, asked };
}

const click = async (fixture: { nativeElement: HTMLElement } & Parameters<typeof settle>[0], id: string) => {
	(fixture.nativeElement.querySelector(`#${id}`) as HTMLButtonElement).click();
	await settle(fixture);
};
const text = (fixture: { nativeElement: HTMLElement }, id: string) =>
	fixture.nativeElement.querySelector(`#${id}`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('a posted run taken back (NB-01)', () => {
	it('is undone with the reason typed, at the version shown, and payroll is read again', async () => {
		const { fixture, gateway, notifier, invalidate, asked } = await opened(run(), {
			answer: (ask) => ask.act('Wrong attendance'),
		});
		await click(fixture, 'run_undo_posting');
		expect(asked[0]).toMatchObject({
			title: 'undo_payroll_title',
			body: 'undo_payroll_body',
			params: { month: '2026-11' },
		});
		expect(gateway.undoPosting).toHaveBeenCalledExactlyOnceWith('2026-11', {
			reason: 'Wrong attendance',
			version: 7,
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: PAYROLL_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});

	it('stays as it is when the question is closed', async () => {
		const { fixture, gateway, notifier, invalidate } = await opened(run());
		await click(fixture, 'run_undo_posting');
		expect(gateway.undoPosting).not.toHaveBeenCalled();
		expect(invalidate).not.toHaveBeenCalled();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});
});

describe('a bonus payment taken back', () => {
	it('names the payment by its amount and day, and is undone for the month’s financial year', async () => {
		const { fixture, page, gateway, notifier, invalidate, asked } = await opened(run({ status: 'paid' }), {
			answer: (ask) => ask.act('Paid twice'),
		});
		await click(fixture, 'run_bonus_undo_bonus-form-1');
		expect(asked[0]).toMatchObject({
			title: 'payroll_bonus_undo_title',
			body: 'payroll_bonus_undo_body',
			params: { amount: page.money(7_000_00), day: page.dayText('2027-04-07') },
		});
		expect(gateway.undoBonus).toHaveBeenCalledExactlyOnceWith(yearOf('2026-11'), {
			paymentId: 'bonus-form-1',
			reason: 'Paid twice',
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: PAYROLL_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});

	it('stays paid when the question is closed', async () => {
		const { fixture, gateway, notifier } = await opened(run({ status: 'paid' }));
		await click(fixture, 'run_bonus_undo_bonus-form-1');
		expect(gateway.undoBonus).not.toHaveBeenCalled();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});
});

describe('a draft gone out of date', () => {
	it('names each person it differs for, with the net it holds and the net now', async () => {
		const outOfDate = [
			{ employeeId: 'e1', name: 'Asha Das', netPaise: 17_820_00, netNowPaise: 5_940_00 },
			{ employeeId: 'e2', name: 'Rafiq Ali', netPaise: 12_000_00, netNowPaise: 12_000_00 },
			{ employeeId: 'e3', name: 'Mita Sen', netPaise: null, netNowPaise: 9_000_00 },
			{ employeeId: 'e4', name: 'Raju Roy', netPaise: 8_000_00, netNowPaise: null },
		];
		const { fixture, page } = await opened(run({ status: 'draft', outOfDate }), {
			words: {
				payroll_run_out_of_date: 'Prepare it again.',
				payroll_run_out_of_date_people: 'It differs for {{names}}.',
			},
		});
		const m = page.money;
		expect(text(fixture, 'run_out_of_date')).toBe(
			`Prepare it again. It differs for Asha Das (${m(17_820_00)} → ${m(5_940_00)}), Rafiq Ali, ` +
				`Mita Sen (— → ${m(9_000_00)}), and Raju Roy (${m(8_000_00)} → —).`,
		);
	});

	it('says only that it is out of date when no person’s pay differs', async () => {
		const { fixture, page } = await opened(run({ status: 'draft', outOfDate: [] }), {
			words: {
				payroll_run_out_of_date: 'Prepare it again.',
				payroll_run_out_of_date_people: 'It differs for {{names}}.',
			},
		});
		expect(text(fixture, 'run_out_of_date')).toBe('Prepare it again.');
		expect(page.outOfDate(run() as never)).toBe('');
	});
});

describe('the figures under the table', () => {
	const version = (from: string, pfWageCapPaise: number) => ({ from, pfWageCapPaise, esiGrossLimitPaise: 21_000_00 });
	const words = { payroll_rule_note: 'PF up to {{pfCap}}, ESI up to {{esiLimit}}' };

	it('are those of the rules the run was worked out by, else those in force at the month’s end', async () => {
		const rules = vi.fn(() => of([version('2026-04-01', 15_000_00), version('2026-10-01', 25_000_00)]));
		const used = await opened(run({ rulesFrom: '2026-04-01' }), { gateway: { rules }, words });
		const m = used.page.money;
		expect(text(used.fixture, 'run_rule_note')).toBe(`PF up to ${m(15_000_00)}, ESI up to ${m(21_000_00)}`);
		const older = await opened(run(), { gateway: { rules }, words });
		expect(text(older.fixture, 'run_rule_note')).toBe(`PF up to ${m(25_000_00)}, ESI up to ${m(21_000_00)}`);
	});

	it('name both ceilings, each with its days, for a month a new one starts inside, once the run used it', async () => {
		const rules = vi.fn(() => of([version('2026-04-01', 15_000_00), version('2026-11-17', 25_000_00)]));
		const two = { ...words, payroll_rule_note_two_ceilings: '{{first}} and {{second}}' };
		const used = await opened(run({ rulesFrom: '2026-11-17' }), { gateway: { rules }, words: two });
		const m = used.page.money;
		expect(text(used.fixture, 'run_rule_note')).toBe(
			`PF up to ${m(15_000_00)} (1–16 Nov 2026) and ${m(25_000_00)} (17–30 Nov 2026), ESI up to ${m(21_000_00)}`,
		);
		// A run worked out before the new ceiling was known names the one it used.
		const before = await opened(run({ rulesFrom: '2026-04-01' }), { gateway: { rules }, words: two });
		expect(text(before.fixture, 'run_rule_note')).toBe(`PF up to ${m(15_000_00)}, ESI up to ${m(21_000_00)}`);
	});

	it('are left out while there are no rules', async () => {
		const { fixture } = await opened(run(), { words });
		expect(text(fixture, 'run_rule_note')).toBeUndefined();
	});
});

describe('wages paid in cash above the day’s limit', () => {
	it('are asked about, then sent again with the answer', async () => {
		const refused = {
			error: {
				error: {
					issues: [
						{
							code: 'cash_payment_over_limit',
							message: 'cash_payment_over_limit',
							params: {
								payee: 'Asha Das',
								people: 1,
								day: '2026-12-01',
								limitINR: 10_000,
								totalINR: 29_880,
							},
						},
					],
				},
			},
		};
		const step = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refused))
			.mockReturnValueOnce(of(run({ status: 'paid' })));
		const { page, notifier, asked } = await opened(run(), {
			gateway: { step },
			answer: () => 'not_deductible',
		});
		page.bankLedgerId.set('cash');
		page.paidOn.set('2026-12-01');
		await page.step(run() as never, 'paid');
		expect(asked[0]).toMatchObject({ payee: 'Asha Das', limitINR: 10_000, totalINR: 29_880 });
		const paid = { to: 'paid', version: 7, bankLedgerId: 'cash', paidOn: '2026-12-01' };
		expect(step.mock.calls).toEqual([
			['2026-11', paid],
			['2026-11', { ...paid, cashOverLimit: 'not_deductible' }],
		]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_run_paid');
	});
});
