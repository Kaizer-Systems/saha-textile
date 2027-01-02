import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AdvancesPage, advanceState } from './advances-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';

/** Advances and loans (accounts brief S9). */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refusal = (code: string) => ({ error: { message: code } });

const SCHEDULE = {
	employeeId: 'e1',
	name: 'Asha Das',
	perMonthPaise: 100_000,
	leftPaise: 300_000,
	given: [
		{ id: 'a1', amountPaise: 400_000, givenOn: '2026-09-05' },
		{ id: 'a2', amountPaise: 100_000, givenOn: '2026-10-05' },
	],
	undone: [],
	rows: [
		{ month: '2026-09', givenPaise: 400_000, recoveredPaise: 0, leftPaise: 400_000, how: 'none' },
		{ month: '2026-10', givenPaise: 100_000, recoveredPaise: 100_000, leftPaise: 400_000, how: 'payroll' },
		{ month: '2026-12', givenPaise: 0, recoveredPaise: 100_000, leftPaise: 200_000, how: 'planned' },
	],
};
const LIST = [SCHEDULE, { ...SCHEDULE, employeeId: 'e2', name: 'Rafiq Ali', leftPaise: 0 }];
const EMPLOYEES = [
	{ id: 'e1', name: 'Asha Das', leftOn: null, version: 7 },
	{ id: 'e3', name: 'Left Already', leftOn: '2026-06-30', version: 1 },
];
const at = '2026-01-01T00:00:00.000Z';
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null, name: 'Bank', createdAt: at, updatedAt: at }],
	ledgers: [{ id: 'hdfc', name: 'HDFC current', groupId: 'g_bank' }],
};

interface Opened {
	close: ReturnType<typeof vi.fn>;
	dismiss: ReturnType<typeof vi.fn>;
	view: EmbeddedViewRef<unknown>;
}

function mount(gateway: Record<string, unknown> = {}, options: { employeeId?: string; permissions?: string[] } = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.adv-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const opened: Opened[] = [];
	const days = dayLimits('2026-12-01', { first: { on: '2026-04-01', why: 'before_books' } });
	const calls = {
		advances: vi.fn(() => of(LIST)),
		advance: vi.fn(() => of(SCHEDULE)),
		employees: vi.fn(() => of(EMPLOYEES)),
		giveAdvance: vi.fn(() => of(SCHEDULE)),
		...gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			AdvancesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: PayrollGateway, useValue: calls },
			days.provider,
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(CHART)) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['payroll.index', 'payroll.post']) },
			},
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.employeeId ? { employeeId: options.employeeId } : {})),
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
						holder.className = 'adv-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						opened.push({ ...ref, view });
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(AdvancesPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier, invalidate, opened, calls, days };
}

async function advances(gateway: Record<string, unknown> = {}, options: Parameters<typeof mount>[1] = {}) {
	const harness = mount(gateway, options);
	await settle(harness.fixture);
	return harness;
}

const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const modal = (selector: string) => document.querySelector(`.adv-test-modal ${selector}`) as HTMLElement | null;
const enter = (control: HTMLElement | null, value: string) => {
	const box = control as HTMLInputElement;
	box.value = value;
	box.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
};
const giveButton = (fixture: { nativeElement: HTMLElement }) =>
	all(fixture, 'button').find((b) => b.textContent?.trim() === 'payroll_give_advance') as
		HTMLButtonElement | undefined;

describe('an advance’s state', () => {
	it('is being recovered while something is left, and recovered once nothing is', () => {
		expect(advanceState({ leftPaise: 1 })).toBe('recovering');
		expect([advanceState({ leftPaise: 0 }), advanceState({ leftPaise: -5 })]).toEqual(['recovered', 'recovered']);
	});
});

describe('everyone given an advance', () => {
	it('lists each person with a link to their schedule, reading the list and not one person', async () => {
		const { fixture, page, calls } = await advances();
		expect(calls.advances).toHaveBeenCalled();
		expect(calls.advance).not.toHaveBeenCalled();
		expect(all(fixture, 'a[href="/payroll/advances/e1"]')).toHaveLength(1);
		expect(page.given(SCHEDULE as never)).toBe(500_000);
		expect(page.staff().map((e) => e.id)).toEqual(['e1']);
		expect(page.banks()).toEqual([{ id: 'hdfc', name: 'HDFC current' }]);
		expect(page.bankOptions()).toEqual([
			{ value: '', label: '—' },
			{ value: 'hdfc', label: 'HDFC current' },
		]);
		expect(page.staffOptions().map((o) => o.value)).toEqual(['', 'e1']);
		expect(page.month('2026-11')).toBe('November 2026');
		expect(page.day('2026-09-05')).toBeTruthy();
	});

	it('says when no one has an advance', async () => {
		const { fixture } = await advances({ advances: vi.fn(() => of([])) });
		expect(fixture.nativeElement.querySelector('tbody td[colspan]')).not.toBeNull();
	});
});

describe('one person’s schedule', () => {
	it('shows each month’s recovery, a dash for months with none, and a way back to everyone', async () => {
		const { fixture, calls } = await advances({}, { employeeId: 'e1' });
		expect(calls.advance).toHaveBeenCalledWith('e1');
		expect(calls.advances).not.toHaveBeenCalled();
		const rows = all(fixture, 'tbody tr');
		expect(rows).toHaveLength(3);
		expect(rows[0]?.textContent).toContain('—');
		expect(rows[1]?.textContent).toContain('payroll_how_payroll');
		expect(rows[2]?.textContent).toContain('payroll_how_planned');
		expect(all(fixture, 'a[href="/payroll/advances"]')).toHaveLength(1);
	});
});

describe('an advance given by mistake', () => {
	const MIXED = {
		...SCHEDULE,
		given: [
			{ id: 'adv_1', amountPaise: 1_200_000, givenOn: '2026-12-01', voucherId: 'jv_1' },
			{ id: 'adv_over_2026-09_e1', amountPaise: 60_000, givenOn: '2026-10-05', voucherId: 'jv_2' },
			{ id: 'adv_short_sheet_1', amountPaise: 50_000, givenOn: '2026-10-06', voucherId: 'jv_3' },
		],
		undone: [
			{
				id: 'adv_0',
				amountPaise: 500_000,
				givenOn: '2026-11-01',
				voucherId: 'jv_0',
				undone: { on: '2026-11-02', reason: 'Entered twice' },
			},
		],
	};
	const show = (over: Record<string, unknown> = {}, permissions = ['payroll.index', 'payroll.post']) =>
		advances({ advance: vi.fn(() => of(MIXED)), ...over }, { employeeId: 'e1', permissions });

	it('has an undo with its name beside it, and links to its entry; the others have none; those undone are listed', async () => {
		const { fixture } = await show();
		const buttons = all(fixture, 'button[id^="adv_undo_"]');
		expect(buttons.map((b) => [b.id, b.title])).toEqual([['adv_undo_adv_1', 'undo_this']]);
		expect(all(fixture, 'a[href^="/accounts/vouchers/"]').map((a) => a.getAttribute('href'))).toEqual([
			'/accounts/vouchers/jv_1',
			'/accounts/vouchers/jv_2',
			'/accounts/vouchers/jv_3',
		]);
		expect(all(fixture, '[id^="adv_undone_"]').map((line) => line.id)).toEqual(['adv_undone_adv_0']);
		expect(all((await show({}, ['payroll.index'])).fixture, 'button[id^="adv_undo_"]')).toEqual([]);
	});

	it('asks why, undoes it and reads payroll again; closed without an answer, it changes nothing', async () => {
		const undoAdvance = vi.fn(() => of(SCHEDULE));
		const { fixture, notifier, invalidate } = await show({ undoAdvance });
		const press = async (answer: 'yes' | 'close') => {
			vi.mocked(TestBed.inject(NgbModal).open).mockImplementationOnce(() => {
				const popup = { start: vi.fn() };
				const result = Promise.resolve().then(async () => {
					const ask = popup.start.mock.calls[0]?.[0];
					expect(ask).toMatchObject({
						title: 'payroll_advance_undo_title',
						body: 'payroll_advance_undo_body',
						params: { amount: '₹12,000.00', name: 'Asha Das', date: expect.stringContaining('2026') },
					});
					if (answer === 'close') throw new Error('closed');
					return ask.act('Entered twice');
				});
				return { componentInstance: popup, result } as never;
			});
			all(fixture, '#adv_undo_adv_1')[0]?.click();
			await settle(fixture);
		};
		await press('close');
		expect([undoAdvance.mock.calls.length, invalidate.mock.calls.length]).toEqual([0, 0]);
		await press('yes');
		expect(undoAdvance).toHaveBeenCalledWith('e1', 'adv_1', { reason: 'Entered twice' });
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['payroll'] });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
	});
});

describe('someone who has left and still owes', () => {
	const LEFT = { id: 'e1', name: 'Asha Das', leftOn: '2026-10-20', advanceDueINR: 2_500, version: 7 };

	it('says so on their page, and receives it back or writes it off instead of giving another', async () => {
		const settleOverpayment = vi.fn((_id: string, _write: unknown) => of(SCHEDULE));
		const { fixture, page, notifier, opened, days } = await advances(
			{ employees: vi.fn(() => of([LEFT])), settleOverpayment },
			{ employeeId: 'e1' },
		);
		expect(fixture.nativeElement.querySelector('#adv_left_owing')?.textContent).toContain('payroll_left_owing');
		expect(giveButton(fixture)).toBeUndefined();
		(fixture.nativeElement.querySelector('#adv_settle') as HTMLButtonElement).click();
		expect(page.settling()).toMatchObject({ employeeId: 'e1', name: 'Asha Das' });
		expect(page.settle().amountINR).toBe(2_500);
		// Its day starts on today by the API's clock; a day after it keeps the button shut.
		const view = (opened[0] as Opened).view;
		view.detectChanges();
		expect(days.asked).toEqual([{ field: 'payroll.advanceSettledOn', record: 'e1' }]);
		expect(page.settle().on).toBe('2026-12-01');
		page.patchSettle({ how: 'written_off', reason: 'Not traceable', on: '2026-12-02' });
		view.detectChanges();
		expect((modal('#settle_save') as HTMLButtonElement).disabled).toBe(true);
		page.patchSettle({ on: '2026-11-30' });
		view.detectChanges();
		expect((modal('#settle_save') as HTMLButtonElement).disabled).toBe(false);
		await page.saveSettle();
		expect(settleOverpayment).toHaveBeenCalledWith(
			'e1',
			expect.objectContaining({
				how: 'written_off',
				amountINR: 2_500,
				on: '2026-11-30',
				ledgerId: null,
				reason: 'Not traceable',
				version: 7,
			}),
		);
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_paid_over_settled');
	});

	it('is marked in the list; someone who left owing nothing is not, and is given no more', async () => {
		const list = await advances({ employees: vi.fn(() => of([LEFT])) });
		expect(all(list.fixture, 'tbody tr')[0]?.textContent).toContain('payroll_paid_over_has_left');
		const clear = await advances(
			{ employees: vi.fn(() => of([{ ...LEFT, advanceDueINR: 0 }])) },
			{ employeeId: 'e1' },
		);
		expect(clear.fixture.nativeElement.querySelector('#adv_left_owing, #adv_settle')).toBeNull();
		expect(giveButton(clear.fixture)).toBeUndefined();
	});
});

describe('giving an advance', () => {
	it('keeps the day shut until a person is picked, whose days it then asks for', async () => {
		const { fixture, page, opened, days } = await advances();
		(giveButton(fixture) as HTMLButtonElement).click();
		const { view } = opened[0] as Opened;
		view.detectChanges();
		const box = () => modal('#adv_on') as HTMLInputElement;
		expect([box().disabled, box().value, days.asked]).toEqual([true, '', []]);
		page.patch({ employeeId: 'e1' });
		view.detectChanges();
		expect([box().disabled, page.form().givenOn, days.asked.at(-1)?.record]).toEqual([false, '2026-12-01', 'e1']);
	});

	it('opens for the person shown, needs whom, from where and how much, and gives it with their version', async () => {
		const { fixture, page, opened, calls, notifier, invalidate, days } = await advances({}, { employeeId: 'e1' });
		page.patch({ amountINR: 99 });
		(giveButton(fixture) as HTMLButtonElement).click();
		const popup = opened[0] as Opened;
		expect(page.form()).toMatchObject({ employeeId: 'e1', amountINR: 0, ledgerId: '', perMonthINR: 0, note: '' });
		const confirm = [...document.querySelectorAll('.adv-test-modal button')].at(-1) as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		// Employee and Paid from are theme dropdowns (dd-u_adv_give): their picks go through patch().
		expect(modal('select2#adv_emp')).not.toBeNull();
		expect(page.staffOptions().map((o) => o.value)).toContain('e1');
		enter(modal('#adv_amount'), '6000');
		// Given on starts on today by the API's clock, asked for this person; nothing written into the page's box counts.
		popup.view.detectChanges();
		expect(days.asked).toEqual([{ field: 'payroll.advanceGivenOn', record: 'e1' }]);
		expect(page.form().givenOn).toBe('2026-12-01');
		enter(modal('#adv_on'), '2027-12-01');
		expect(page.form().givenOn).toBe('2026-12-01');
		page.patch({ ledgerId: 'hdfc' });
		enter(modal('#adv_month'), '1000');
		enter(modal('#adv_note'), 'Festival advance');
		page.patch({ givenOn: '2026-12-02' });
		popup.view.detectChanges();
		expect([confirm.disabled, modal('#adv_on')?.classList.contains('is-invalid')]).toEqual([true, true]);
		page.patch({ givenOn: '2026-11-20' });
		popup.view.detectChanges();
		expect([confirm.disabled, (modal('#adv_on') as HTMLInputElement).value]).toEqual([false, 'Fri, 20 Nov 2026']);
		confirm.click();
		await settle(fixture);
		expect(calls.giveAdvance).toHaveBeenCalledWith('e1', {
			amountINR: 6_000,
			givenOn: '2026-11-20',
			ledgerId: 'hdfc',
			perMonthINR: 1_000,
			note: 'Festival advance',
			cashOverLimit: null,
			version: 7,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_advance_given');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['payroll'] });
		expect(popup.close).toHaveBeenCalled();
		(modal('.btn-close') as HTMLButtonElement).click();
		expect(popup.dismiss).toHaveBeenCalled();
	});

	it('picks the person in the list view, sends version 0 for someone unknown, and names a refusal', async () => {
		const giveAdvance = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('employee_changed')))
			.mockReturnValueOnce(of(SCHEDULE));
		const { fixture, page, opened, notifier } = await advances({ giveAdvance });
		(giveButton(fixture) as HTMLButtonElement).click();
		expect(page.form().employeeId).toBe('');
		page.patch({ employeeId: 'e1' });
		expect(page.form().employeeId).toBe('e1');
		page.patch({ employeeId: 'e9', amountINR: 100, ledgerId: 'hdfc' });
		await page.give();
		expect(notifier.showError).toHaveBeenCalledWith('Someone else changed this employee. Reload the page.');
		expect(opened[0]?.close).not.toHaveBeenCalled();
		await page.give();
		expect(giveAdvance).toHaveBeenLastCalledWith('e9', expect.objectContaining({ version: 0 }));
		expect(page.busy()).toBe(false);
	});

	it('gives with no pop-up open, and offers no Give to someone who may not post', async () => {
		const { page, notifier } = await advances();
		page.patch({ employeeId: 'e1', amountINR: 100, ledgerId: 'hdfc' });
		await page.give();
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_advance_given');
		const reader = await advances({}, { permissions: ['payroll.index'] });
		expect(giveButton(reader.fixture)).toBeUndefined();
	});

	it('has no banks or staff before the chart and people are read', () => {
		const { page } = mount({ employees: vi.fn(() => of()) });
		expect([page.banks(), page.staff()]).toEqual([[], []]);
	});
});

describe('Record money paid over, refused by the books', () => {
	it('says the month is locked, in words, and frees the page', async () => {
		const { page, notifier } = await advances({
			recordOverpayment: vi.fn(() =>
				throwError(() => ({
					error: {
						error: {
							issues: [
								{
									path: ['request'],
									code: 'voucher_problem:period_locked',
									message: 'voucher_problem:period_locked',
								},
							],
						},
					},
				})),
			),
		});
		page.recording.set({ month: '2026-10', employeeId: 'e1' } as never);
		await page.saveRecord();
		expect(notifier.showError.mock.calls).toEqual([['That month is locked.']]);
		expect(page.busy()).toBe(false);
	});
});
