// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AdvancesPage, paidOverGuess } from './advances-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';

/** The Paid over tab of Advances: money paid for days after someone's last day, recorded, then received back or written off. */

const over = (patch: Record<string, unknown> = {}) => ({
	month: '2026-10',
	employeeId: 'e1',
	name: 'Asha Das',
	paidDays: 31,
	daysEmployed: 20,
	netPaise: 1_550_000,
	grossPaise: 1_700_000,
	tdsPaise: 0,
	recordedPaise: null,
	hasLeft: true,
	...patch,
});
const LEFT = { id: 'e1', name: 'Asha Das', leftOn: '2026-10-20', advanceDueINR: 5_500, version: 7 };
const STAYING = { id: 'e2', name: 'Rafiq Ali', leftOn: null, advanceDueINR: 0, repayInCashINR: 640, version: 3 };
const at = '2026-01-01T00:00:00.000Z';
/** Today in India by the API's clock: the day a box opens on. */
const TODAY = '2026-11-25';
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null, name: 'Bank', createdAt: at, updatedAt: at }],
	ledgers: [{ id: 'hdfc', name: 'HDFC current', groupId: 'g_bank' }],
};

async function page(gateway: Record<string, unknown> = {}, employeeId = '') {
	TestBed.resetTestingModule();
	document.querySelectorAll('.over-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popups: { close: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn>; show: () => void }[] = [];
	const calls = {
		advances: vi.fn(() => of([])),
		advance: vi.fn(() => of({ employeeId, name: 'Rafiq Ali', leftPaise: 0, given: [], undone: [], rows: [] })),
		employees: vi.fn(() => of([LEFT, STAYING])),
		overpayments: vi.fn(() => of([over()])),
		recordOverpayment: vi.fn(() => of({})),
		settleOverpayment: vi.fn(() => of({})),
		...gateway,
	};
	const open = vi.fn((content: TemplateRef<unknown>) => {
		const ref = { close: vi.fn(), dismiss: vi.fn() };
		const view = content.createEmbeddedView({ $implicit: ref });
		TestBed.inject(ApplicationRef).attachView(view);
		view.detectChanges();
		const holder = document.createElement('div');
		holder.className = 'over-test-modal';
		holder.append(...(view.rootNodes as Node[]));
		document.body.append(holder);
		popups.push({ ...ref, show: () => view.detectChanges() });
		return ref;
	});
	const words = TranslocoTestingModule.forRoot({
		langs: { en: PAYROLL_REFUSALS },
		translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
		preloadLangs: true,
	});
	TestBed.configureTestingModule({
		imports: [AdvancesPage, words],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits(TODAY).provider,
			{ provide: PayrollGateway, useValue: calls },
			{ provide: LedgerGateway, useValue: { chart: () => of(CHART) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['payroll.index', 'payroll.post']) } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(employeeId ? { employeeId } : {})) },
			},
			{ provide: NgbModal, useValue: { open } },
		],
	});
	const fixture = TestBed.createComponent(AdvancesPage);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	fixture.detectChanges();
	await settle();
	const root = fixture.nativeElement as HTMLElement;
	const press = async (selector: string) => {
		(root.querySelector(selector) as HTMLButtonElement).click();
		await settle();
	};
	if (!employeeId) await press('#adv_tab_paid_over');
	return { page: fixture.componentInstance, root, press, settle, notifier, popups, calls };
}
const inPopup = <T extends HTMLElement = HTMLElement>(selector: string) =>
	document.querySelector<T>(`.over-test-modal ${selector}`);
const type = (selector: string, value: string) => {
	const box = inPopup<HTMLInputElement>(selector) as HTMLInputElement;
	box.value = value;
	box.dispatchEvent(new Event('input'));
};

describe('the first figure for money paid over', () => {
	it('is the net pay for the days after the last day, to the whole rupee and never above the net', () => {
		expect(paidOverGuess({ netPaise: 1_550_000, paidDays: 31, daysEmployed: 20 })).toBe(5_500);
		expect(paidOverGuess({ netPaise: 1_000_000, paidDays: 30, daysEmployed: 23 })).toBe(2_333);
		expect(paidOverGuess({ netPaise: 1_000_050, paidDays: 30, daysEmployed: 0 })).toBe(10_000.5);
		expect(paidOverGuess({ netPaise: 1_000_000, paidDays: 20, daysEmployed: 25 })).toBe(0);
		expect(paidOverGuess({ netPaise: 1_000_000, paidDays: 0, daysEmployed: 0 })).toBe(0);
	});
});

describe('recording money paid over', () => {
	it('opens with the first figure, needs a note, and records what was typed with the person’s version', async () => {
		const { page: component, root, press, settle, popups, calls, notifier } = await page();
		// Until it is recorded, nothing of it is owed.
		expect(component.owes(over())).toBe(0);
		expect(root.querySelector('#adv_paid_over')?.textContent).toContain('payroll_paid_over_not_recorded');
		await press('#adv_record_2026-10_e1');
		const save = inPopup<HTMLButtonElement>('#over_save') as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		// Someone who has left is paid no more, so nothing is asked about each month.
		expect(inPopup('#over_month')).toBeNull();
		type('#over_amount', '5400');
		type('#over_note', 'Paid for the whole month');
		popups[0]?.show();
		expect(save.disabled).toBe(false);
		save.click();
		await settle();
		expect(calls.recordOverpayment).toHaveBeenCalledExactlyOnceWith('2026-10', 'e1', {
			amountINR: 5_400,
			perMonthINR: 0,
			note: 'Paid for the whole month',
			version: 7,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_paid_over_recorded');
		expect(popups[0]?.close).toHaveBeenCalled();
	});

	it('asks someone still on the roll how much each month takes back', async () => {
		const row = over({ employeeId: 'e2', name: 'Rafiq Ali', hasLeft: false });
		const { page: component, press, settle, popups, calls } = await page({ overpayments: vi.fn(() => of([row])) });
		await press('#adv_record_2026-10_e2');
		expect(component.record()).toEqual({ amountINR: 5_500, perMonthINR: 0, note: '' });
		type('#over_month', '1100');
		type('#over_note', 'Joined late');
		popups[0]?.show();
		(inPopup('#over_save') as HTMLButtonElement).click();
		await settle();
		expect(calls.recordOverpayment).toHaveBeenCalledWith(
			'2026-10',
			'e2',
			expect.objectContaining({ amountINR: 5_500, perMonthINR: 1_100, version: 3 }),
		);
	});

	it('says why it was refused and stays open; with nobody picked it asks nothing', async () => {
		const refused = throwError(() => ({ error: { message: 'payroll_overpayment_over_net' } }));
		const recordOverpayment = vi.fn(() => refused);
		const {
			page: component,
			press,
			notifier,
			popups,
		} = await page({
			recordOverpayment,
			employees: vi.fn(() => of([])),
		});
		await component.saveRecord();
		expect(recordOverpayment).not.toHaveBeenCalled();
		await press('#adv_record_2026-10_e1');
		await component.saveRecord();
		// A person the list doesn't hold goes with version 0, which the API refuses if they have changed.
		expect(recordOverpayment).toHaveBeenCalledWith('2026-10', 'e1', expect.objectContaining({ version: 0 }));
		expect(notifier.showError).toHaveBeenCalledWith("That is more than the month's net pay.");
		expect(popups[0]?.close).not.toHaveBeenCalled();
		expect(component.busy()).toBe(false);
	});
});

describe('money paid over and recorded', () => {
	it('is received back from someone who has left, once it is said where it came in', async () => {
		const {
			page: component,
			root,
			press,
			settle,
			popups,
			calls,
			notifier,
		} = await page({
			overpayments: vi.fn(() => of([over({ recordedPaise: 550_000 })])),
		});
		expect(root.querySelector('#adv_paid_over')?.textContent).toContain('payroll_paid_over_owes');
		await press('#adv_settle_2026-10_e1');
		expect(component.settling()).toEqual({ employeeId: 'e1', name: 'Asha Das', left: true });
		const save = inPopup<HTMLButtonElement>('#settle_save') as HTMLButtonElement;
		type('#settle_reason', 'Paid back by transfer');
		// The box puts today there once it has read the days that work.
		await settle();
		popups[0]?.show();
		expect(component.settle().on).toBe(TODAY);
		expect(save.disabled).toBe(true);
		component.patchSettle({ ledgerId: 'hdfc' });
		pickDay(inPopup('#settle_on'), '2026-11-20');
		popups[0]?.show();
		expect(save.disabled).toBe(false);
		save.click();
		await settle();
		expect(calls.settleOverpayment).toHaveBeenCalledExactlyOnceWith('e1', {
			how: 'collected',
			amountINR: 5_500,
			on: '2026-11-20',
			ledgerId: 'hdfc',
			reason: 'Paid back by transfer',
			version: 7,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_paid_over_settled');
	});

	it('needs no account to be written off, only the day and the reason', async () => {
		const { page: component } = await page();
		component.patchSettle({ how: 'written_off', amountINR: 100, reason: 'Not traceable' });
		// Nor before its day is there.
		expect(component.settleReady()).toBe(false);
		component.patchSettle({ on: TODAY });
		expect(component.settleReady()).toBe(true);
		component.patchSettle({ reason: ' x ' });
		expect(component.settleReady()).toBe(false);
		component.patchSettle({ reason: 'Not traceable', amountINR: 0 });
		expect(component.settleReady()).toBe(false);
	});

	it('of someone still paid is only marked: the payroll takes it back', async () => {
		const { root } = await page({
			overpayments: vi.fn(() => of([over({ employeeId: 'e2', hasLeft: false, recordedPaise: 550_000 })])),
		});
		expect(root.querySelector('#adv_paid_over')?.textContent).toContain('payroll_paid_over_recorded');
		expect(root.querySelector('[id^="adv_settle_"]')).toBeNull();
	});

	it('is worded with its values when the books refuse it; with nobody picked it asks nothing', async () => {
		const issue = { message: 'employee_advance_in_run', params: { month: '2026-11', askedINR: 1_000 } };
		const refusal = { error: { message: 'Validation failed', issues: [issue] } };
		const settleOverpayment = vi.fn(() => throwError(() => refusal));
		const {
			page: component,
			press,
			notifier,
		} = await page({
			settleOverpayment,
			employees: vi.fn(() => of([{ ...LEFT, version: undefined }])),
			overpayments: vi.fn(() => of([over({ recordedPaise: 550_000 })])),
		});
		await component.saveSettle();
		expect(settleOverpayment).not.toHaveBeenCalled();
		await press('#adv_settle_2026-10_e1');
		await component.saveSettle();
		expect(settleOverpayment).toHaveBeenCalledWith('e1', expect.objectContaining({ version: 0 }));
		expect(notifier.showError).toHaveBeenCalledWith(
			expect.stringContaining('The approved payroll for November 2026 will take ₹1,000 of this advance'),
		);
		expect(component.busy()).toBe(false);
	});
});

describe('a cash shortage repaid in cash by someone on the roll', () => {
	it('is received on their own page, for what they are to repay in cash', async () => {
		const { page: component, press } = await page({}, 'e2');
		await press('#adv_receive');
		expect(component.settling()).toEqual({ employeeId: 'e2', name: 'Rafiq Ali', left: false });
		expect(component.settle()).toMatchObject({ how: 'collected', amountINR: 640, ledgerId: '', reason: '' });
	});
});
