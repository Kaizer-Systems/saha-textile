import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { rupeesInWords } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList } from '@shared/ui/select/select.testing';

import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import {
	DEDUCTION_KINDS,
	EARNING_KINDS,
	keptEarnings,
	PAYSLIP_DEDUCTIONS,
	PAYSLIP_HEADS,
	PayslipEditPage,
	revisedFrom,
	rulesOf,
} from './payslip-edit-page';

import type { PayrollRow } from '@saha-textile/contracts';

/**
 * Edit payslip (brief 26 PE1, PE2): every line of a draft payslip typed over or added to, worked out again as it is
 * typed by the run's own rules, "By the rules" beside each line with ↺ and its reason, and the checks.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
/** ₹20,000 a month: basic 10,000, HRA 5,000, special 5,000; PF on basic, ESI under ₹21,000, PT ₹150, TDS ₹1,000. */
const row = (over: Record<string, unknown> = {}) =>
	({
		employeeId: 'e1',
		name: 'Asha Das',
		locationId: 'l1',
		paidDays: 30,
		grossPaise: 2_000_000,
		pfWagesPaise: 1_000_000,
		pfEmployeePaise: 120_000,
		pfEmployerPaise: 120_000,
		epsPaise: 83_300,
		esiEmployeePaise: 15_000,
		esiEmployerPaise: 65_000,
		ptPaise: 15_000,
		tdsPaise: 100_000,
		advancePaise: 50_000,
		netPaise: 1_700_000,
		stateCode: '19',
		headsPaise: { basic: 1_000_000, hra: 500_000, special: 500_000 },
		...over,
	}) as unknown as PayrollRow;
const WEST_BENGAL = {
	stateCode: '19',
	ptFrequency: 'monthly',
	ptSlabs: [
		{ upToPaise: 1_000_000, taxPaise: 0 },
		{ upToPaise: 2_500_000, taxPaise: 15_000 },
		{ upToPaise: null, taxPaise: 20_000 },
	],
	ptMonths: [],
	ptDueDay: 21,
	lwfEmployeePaise: 0,
	lwfEmployerPaise: 0,
	lwfMonths: [],
	lwfDueDay: 15,
	minimumWages: [{ from: '2026-04-01', levels: { skilled: 900_000 } }],
};
const version = (over: Record<string, unknown> = {}) => ({
	id: 'v5',
	from: '2026-04-01',
	pfRatePct: 12,
	pfWageCapPaise: 1_500_000,
	epsRatePct: 8.33,
	epsCapPaise: 125_000,
	esiEmployeePct: 0.75,
	esiEmployerPct: 3.25,
	esiGrossLimitPaise: 2_100_000,
	states: [WEST_BENGAL],
	...over,
});
const ASHA = { id: 'e1', name: 'Asha Das', pfOn: true, esiOn: true, gender: 'woman', skillLevel: 'skilled' };

interface Options {
	run?: unknown;
	employees?: unknown[];
	versions?: unknown[];
	params?: Record<string, string>;
	gateway?: Record<string, unknown>;
}

async function editing(options: Options = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const current = { value: options.run ?? { month: '2026-11', status: 'draft', version: 4, rows: [row()] } };
	const gateway = {
		run: vi.fn(() => (current.value === null ? NEVER : of(current.value))),
		employees: vi.fn(() => of(options.employees ?? [ASHA])),
		rules: vi.fn(() => of(options.versions ?? [version()])),
		editPayslip: vi.fn(() => of({})),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			PayslipEditPage,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.params ?? { month: '2026-11', employeeId: 'e1' })) },
			},
			{ provide: PayrollGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.edit']) } },
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(PayslipEditPage);
	fixture.detectChanges();
	await settle(fixture);
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (box: Element | null, value: string) => {
		if (isList(box)) choose(box, value);
		else {
			(box as HTMLInputElement).value = value;
			box?.dispatchEvent(new Event('input'));
		}
		await settle(fixture);
	};
	return {
		fixture,
		page: fixture.componentInstance,
		gateway,
		notifier,
		navigate,
		current,
		find,
		enter,
		settle: () => settle(fixture),
	};
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();

describe('a payslip as the rules made it', () => {
	it('keeps the rules’ payslip saved on an edited row, and builds it from the row otherwise', () => {
		const byRules = { ...rulesOf(row()), netPaise: 1 };
		expect(rulesOf(row({ byRules }))).toBe(byRules);
		expect(rulesOf(row())).toEqual({
			headsPaise: { basic: 1_000_000, hra: 500_000, special: 500_000 },
			grossPaise: 2_000_000,
			pfEmployeePaise: 120_000,
			pfEmployerPaise: 120_000,
			esiEmployeePaise: 15_000,
			esiEmployerPaise: 65_000,
			ptPaise: 15_000,
			tdsPaise: 100_000,
			advancePaise: 50_000,
			netPaise: 1_700_000,
			pfWagesPaise: 1_000_000,
			epsPaise: 83_300,
		});
		expect(rulesOf(row({ headsPaise: undefined })).headsPaise).toEqual({});
		expect([PAYSLIP_HEADS.length, PAYSLIP_DEDUCTIONS, EARNING_KINDS, DEDUCTION_KINDS]).toEqual([
			6,
			['pf', 'esi', 'pt', 'tds', 'advance'],
			['taxable', 'exempt', 'reimbursement', 'arrears'],
			['after_tax', 'before_tax', 'tax_adjustment'],
		]);
	});
});

describe('Edit payslip (PE1, PE2)', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	it('opens a draft payslip as the rules made it: its heads, every deduction, the totals and no checks', async () => {
		const { page, find } = await editing();
		expect(text(find('h5.mb-1'))).toBe('Asha Das · November 2026');
		expect(text(find('h5.mb-1 + small'))).toBe('pe_sub');
		expect(page.edits()).toEqual({ heads: {}, added: [], deductions: {}, reasons: {} });
		expect(page.lines()).toEqual(page.byRules());
		expect(page.lines()).toMatchObject({
			grossPaise: 2_000_000,
			pfEmployeePaise: 120_000,
			esiEmployeePaise: 15_000,
			ptPaise: 15_000,
			tdsPaise: 100_000,
			advancePaise: 50_000,
			netPaise: 1_700_000,
		});
		// Only the heads the rules pay show; every deduction does.
		expect(PAYSLIP_HEADS.map((h) => !!find(`#pe_line_${h}`))).toEqual([true, false, true, false, true, false]);
		expect(PAYSLIP_DEDUCTIONS.map((d) => find(`#pe_line_${d}`)?.value)).toEqual([
			'1200',
			'150',
			'150',
			'1000',
			'500',
		]);
		expect(find('#pe_line_basic')?.value).toBe('10000');
		expect([find('#pe_reset_basic'), find('#pe_why_basic'), find('small.text-muted + small')]).toEqual([
			null,
			null,
			null,
		]);
		expect(text(find('#pe_gross'))).toBe(`${page.money(2_000_000)} → ${page.money(2_000_000)}`);
		expect(text(find('#pe_net'))).toBe(`${page.money(1_700_000)} → ${page.money(1_700_000)}`);
		expect(page.deductionsTotal(page.lines() as NonNullable<ReturnType<typeof page.lines>>)).toBe(300_000);
		expect(page.inWords()).toMatch(/seventeen thousand/i);
		expect([page.checks(), page.blocking(), text(find('.col-xxl-4 p.text-muted'))]).toEqual([
			[],
			false,
			'pe_checks_none',
		]);
		expect(find<HTMLButtonElement>('#pe_save')?.disabled).toBe(false);
	});

	it('works a head typed over out again: PF, ESI and the State’s tax follow, and it asks why', async () => {
		const { page, find, enter } = await editing();
		await enter(find('#pe_line_basic'), '12000');
		expect([page.edits().heads, page.typed('basic'), page.rule('basic'), page.now('basic')]).toEqual([
			{ basic: 1_200_000 },
			true,
			1_000_000,
			1_200_000,
		]);
		// ₹22,000 is over ESI's ₹21,000; PF is 12% of the new basic; the State's slab still gives ₹150.
		expect(page.lines()).toMatchObject({
			grossPaise: 2_200_000,
			pfEmployeePaise: 144_000,
			esiEmployeePaise: 0,
			ptPaise: 15_000,
			netPaise: 2_200_000 - 144_000 - 15_000 - 100_000 - 50_000,
		});
		expect(page.now('pf')).toBe(144_000);
		// PF was not typed: its "why" cell says it follows the lines above.
		const pfWhy = find('#pe_line_pf')?.closest('td')?.nextElementSibling as HTMLElement;
		expect(text(pfWhy.querySelector('small'))).toBe('pe_follows');
		expect(find('#pe_reset_basic')?.title).toBe('pe_reset');
		const check = find('#pe_check_reason_needed_basic') as HTMLElement;
		expect([check.classList.contains('alert-warning'), text(check)]).toEqual([true, 'pe_check_reason_needed']);
		expect(page.lineWord('basic')).toBe('payroll_head_basic');
		await enter(find('#pe_why_basic'), 'Promoted to senior');
		expect([page.edits().reasons, find('#pe_check_reason_needed_basic')]).toEqual([
			{ basic: 'Promoted to senior' },
			null,
		]);
		find<HTMLButtonElement>('#pe_reset_basic')?.click();
		expect([page.edits().heads, page.edits().reasons, page.typed('basic')]).toEqual([{}, {}, false]);
	});

	it('takes a line in rupees never below nothing, and a cleared box back to the rules, heads and deductions alike', async () => {
		const { page, find, enter } = await editing();
		page.setLine('da', 'lots');
		page.setLine('hra', -5);
		page.setLine('advance', '12.345');
		expect([page.edits().heads, page.edits().deductions]).toEqual([{ da: 0, hra: 0 }, { advance: 1_235 }]);
		await enter(find('#pe_line_advance'), '');
		page.setLine('hra', undefined);
		page.setLine('da', null);
		expect([page.edits().heads, page.edits().deductions]).toEqual([{}, {}]);
		page.setReason('pf', '');
		expect(page.edits().reasons).toEqual({});
	});

	it('refuses PF below the law and a lower TDS without a reason, and warns of tax off the slab', async () => {
		const { page, find, enter } = await editing();
		await enter(find('#pe_line_pf'), '500');
		const pf = find('#pe_check_pf_below_law_pf') as HTMLElement;
		expect([pf.classList.contains('alert-danger'), page.blocking()]).toEqual([true, true]);
		expect(find<HTMLButtonElement>('#pe_save')?.disabled).toBe(false);
		await enter(find('#pe_line_tds'), '0');
		expect(find('#pe_check_tds_lowered_without_reason_tds')?.classList.contains('alert-danger')).toBe(true);
		// TDS asks for its reason only in its own check.
		expect(find('#pe_check_reason_needed_tds')).toBeNull();
		await enter(find('#pe_why_tds'), 'Declared rent after the run');
		expect(find('#pe_check_tds_lowered_without_reason_tds')).toBeNull();
		await enter(find('#pe_line_pt'), '200');
		expect(find('#pe_check_pt_off_slab_pt')?.classList.contains('alert-warning')).toBe(true);
		expect(page.lineWord('pt')).toBe('pe_deduction_pt');
		find<HTMLButtonElement>('#pe_reset_pf')?.click();
		await enter(find('#pe_line_esi'), '0');
		expect(find('#pe_check_esi_below_law_esi')).not.toBeNull();
	});

	it('refuses a payslip whose net goes below nothing or whose deductions pass half the wages', async () => {
		const { page, find, enter } = await editing();
		await enter(find('#pe_line_advance'), '30000');
		expect(page.checks().map((c) => c.code)).toEqual(['net_below_zero', 'deductions_over_half', 'reason_needed']);
		expect(text(find('#pe_check_net_below_zero'))).toBe('pe_check_net_below_zero');
	});

	it('warns when the heads fall under the State’s minimum wage for the person’s skill', async () => {
		const { page, find, enter } = await editing();
		await enter(find('#pe_line_basic'), '8000');
		expect(page.checks().map((c) => c.code)).toEqual(['reason_needed', 'below_minimum_wage']);
		expect(find('#pe_check_below_minimum_wage')?.classList.contains('alert-warning')).toBe(true);
	});

	it('adds earnings and deductions of any kind, named before saving, never below nothing, monthly or once', async () => {
		const { page, find, enter, settle } = await editing();
		await enter(find('#pe_add_earning_kind'), 'reimbursement');
		find<HTMLButtonElement>('#pe_add_earning')?.click();
		await settle();
		const earning = page.earningLines()[0];
		expect(earning).toEqual({
			id: `l${Date.now().toString(36)}0`,
			kind: 'reimbursement',
			name: '',
			paise: 0,
			oneOff: true,
		});
		const id = earning?.id ?? '';
		expect(find(`#pe_added_name_${id}`)?.classList.contains('is-invalid')).toBe(true);
		expect([page.unnamed(), find<HTMLButtonElement>('#pe_save')?.disabled]).toEqual([true, true]);
		expect(text(find(`#pe_added_name_${id} + small`))).toBe('pe_kind_reimbursement · pe_one_off');
		await enter(find(`#pe_added_name_${id}`), 'Travel to Sodepur');
		await enter(find(`#pe_added_amount_${id}`), '250.5');
		expect([page.unnamed(), page.edits().added[0]?.paise, page.lines()?.reimbursementsPaise]).toEqual([
			false,
			25_050,
			25_050,
		]);
		page.setAmount(id, -3);
		expect(page.edits().added[0]?.paise).toBe(0);
		page.setAmount(id, 'a lot');
		expect(page.edits().added[0]?.paise).toBe(0);
		find(`#pe_added_monthly_${id}`)?.click();
		await settle();
		expect([page.edits().added[0]?.oneOff, text(find(`#pe_added_name_${id} + small`))]).toEqual([
			false,
			'pe_kind_reimbursement · pe_monthly',
		]);
		await enter(find('#pe_add_deduction_kind'), 'before_tax');
		find<HTMLButtonElement>('#pe_add_deduction')?.click();
		await settle();
		const deduction = page.deductionLines()[0];
		expect([deduction?.kind, deduction?.id]).toEqual(['before_tax', `l${Date.now().toString(36)}1`]);
		await enter(find(`#pe_added_name_${deduction?.id}`), 'Canteen');
		await enter(find(`#pe_added_amount_${deduction?.id}`), '300');
		expect(text(find(`#pe_added_name_${deduction?.id} + small`))).toBe('pe_kind_before_tax');
		expect(page.lines()?.otherDeductionsPaise).toBe(30_000);
		find<HTMLButtonElement>(`#pe_added_remove_${deduction?.id}`)?.click();
		find<HTMLButtonElement>(`#pe_added_remove_${id}`)?.click();
		expect(page.edits().added).toEqual([]);
	});

	it('saves the edits to the draft run and goes back to it, or names a refusal', async () => {
		const { page, gateway, notifier, navigate, find, enter } = await editing();
		await enter(find('#pe_line_basic'), '11000');
		find<HTMLButtonElement>('#pe_save')?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.editPayslip).toHaveBeenCalledWith('2026-11', 'e1', { ...page.edits(), version: 4 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('pe_saved');
		expect(navigate).toHaveBeenCalledWith(['/payroll/runs'], { queryParams: { month: '2026-11' } });
		gateway.editPayslip.mockReturnValueOnce(throwError(() => ({ error: { message: 'payroll_run_approved' } })));
		await page.save();
		expect(notifier.showError).toHaveBeenCalledWith("This month's payroll is already approved.");
		expect(page.busy()).toBe(false);
	});

	it('opens the edits saved on the row, once, and keeps what is typed when the run is read again', async () => {
		const saved = {
			heads: { hra: 600_000 },
			added: [{ id: 'la', kind: 'taxable', name: 'Festival bonus', paise: 200_000, oneOff: true }],
			deductions: {},
			reasons: { hra: 'Moved to a metro' },
		};
		const run = (version: number, edits: unknown) => ({
			month: '2026-11',
			status: 'draft',
			version,
			rows: [row({ edits })],
		});
		const { page, find, current, gateway, notifier, settle } = await editing({ run: run(4, saved) });
		expect(page.edits()).toEqual(saved);
		expect(page.edits()).not.toBe(saved);
		expect(find('#pe_why_hra')?.value).toBe('Moved to a metro');
		page.setLine('hra', 700);
		const reads = async (next: unknown) => {
			current.value = next;
			await page.run.refetch();
			await settle();
		};
		const sent = async () => {
			gateway.editPayslip.mockReturnValueOnce(throwError(() => ({ error: { message: 'payroll_run_changed' } })));
			await page.save();
			return (gateway.editPayslip.mock.calls as unknown as [string, string, { version: number }][]).at(-1)?.[2];
		};
		// Somebody else edited another payslip of the run: this one's save goes over the run as it is now.
		await reads(run(5, saved));
		expect(await sent()).toMatchObject({ heads: { hra: 70_000 }, version: 5 });
		// They edited this one: the save names the run the page was filled from, is refused, and what is typed stays.
		await reads(run(6, { ...saved, heads: {} }));
		expect(await sent()).toMatchObject({ heads: { hra: 70_000 }, version: 5 });
		expect(notifier.showError).toHaveBeenLastCalledWith('Someone else changed this payroll. Reload the page.');
		expect(page.edits().heads).toEqual({ hra: 70_000 });
	});

	it('saves nothing before the run is read', async () => {
		const { page, gateway } = await editing({ gateway: { run: vi.fn(() => NEVER) } });
		await page.save();
		expect(gateway.editPayslip).not.toHaveBeenCalled();
	});

	it('works September 2026, when the PF ceiling rose on the 17th, in two parts as the run does', async () => {
		const versions = [
			version(),
			version({ id: 'v6', from: '2026-09-17', pfWageCapPaise: 2_500_000, epsCapPaise: 208_300 }),
		];
		const september = (over: Record<string, unknown> = {}) =>
			editing({
				versions,
				params: { month: '2026-09', employeeId: 'e1' },
				run: { month: '2026-09', status: 'draft', rows: [row({ pfBasePaise: 1_000_000, ...over })] },
			});
		const all = await september();
		expect(rulesOf(row({ pfBasePaise: 1_000_000 })).pfBasePaise).toBe(1_000_000);
		await all.enter(all.find('#pe_line_basic'), '20000');
		// (15,000 × 16 + 20,000 × 14) ÷ 30 = ₹17,333.33, and 12% of it.
		expect(all.page.lines()).toMatchObject({ pfBasePaise: 1_733_333, pfEmployeePaise: 208_000, epsPaise: 144_400 });
		// Employed from the 20th only: within the whole ₹25,000.
		const joiner = await september({ employed: { joinedOn: '2026-09-20', leftOn: null } });
		await joiner.enter(joiner.find('#pe_line_basic'), '20000');
		expect(joiner.page.lines()).toMatchObject({ pfBasePaise: 2_000_000, pfEmployeePaise: 240_000 });
		// Not in the pension scheme, as the run's row says: the same wages, and none of the share to it.
		const outside = await september({ pensionTo: null });
		await outside.enter(outside.find('#pe_line_basic'), '20000');
		expect(outside.page.lines()).toMatchObject({ pfBasePaise: 1_733_333, pfEmployerPaise: 208_000, epsPaise: 0 });
		// In the scheme to the 19th: (15,000 × 16 + 20,000 × 3) ÷ 30 = ₹10,000, and 8.33% of it.
		const ends = await september({ pensionTo: '2026-09-19', epsWagesPaise: 500_000 });
		await ends.enter(ends.find('#pe_line_basic'), '20000');
		expect(ends.page.lines()).toMatchObject({
			pfEmployerPaise: 208_000,
			epsWagesPaise: 1_000_000,
			epsPaise: 83_300,
		});
		expect(rulesOf(row({ epsWagesPaise: 500_000 })).epsWagesPaise).toBe(500_000);
	});

	it('keeps the run’s arrears, extra-day pay and welfare fund, and adds a one-off line to that payslip (payfix)', async () => {
		// ₹3,000 of arrears (₹2,000 of them PF wages), ₹666.67 for an extra day and ₹3 of welfare fund, as the run made
		// them: ESI on the ₹23,666.67, judged on the month's own ₹20,000.
		const withArrears = row({
			grossPaise: 2_366_667,
			pfWagesPaise: 1_200_000,
			pfEmployeePaise: 144_000,
			esiEmployeePaise: 17_800,
			netPaise: 2_039_567,
			arrearsPaise: 300_000,
			arrearsPfWagesPaise: 200_000,
			extraDayPaise: 66_667,
			lwfEmployeePaise: 300,
		});
		const { page, find, settle } = await editing({
			run: { month: '2026-11', status: 'draft', rows: [withArrears] },
		});
		expect(page.lines()).toEqual(page.byRules());
		expect(page.lines()).toMatchObject({ grossPaise: 2_366_667, pfWagesPaise: 1_200_000, netPaise: 2_039_567 });
		page.addLine('taxable');
		const id = page.edits().added[0]?.id ?? '';
		page.setAdded(id, { name: 'Puja incentive' });
		page.setAmount(id, '1000');
		await settle();
		// Only what follows the gross moves: ESI is 0.75% of ₹24,666.67, rounded up; PF and the tax stay.
		expect(page.lines()).toMatchObject({
			grossPaise: 2_366_667 + 100_000,
			pfWagesPaise: 1_200_000,
			pfEmployeePaise: 144_000,
			esiEmployeePaise: 18_600,
			ptPaise: 15_000,
			netPaise: 2_039_567 + 100_000 - 800,
		});
		const lines = page.lines() as NonNullable<ReturnType<typeof page.lines>>;
		expect(page.deductionsTotal(lines)).toBe(144_000 + 18_600 + 15_000 + 100_000 + 50_000 + 300);
		expect(page.checks()).toEqual([]);
		expect(page.inWords()).toBe(rupeesInWords(21_387.67));
		expect(text(find('#pe_net'))).toBe(`${page.money(2_039_567)} → ${page.money(2_138_767)}`);
	});

	it('shows an approved run’s payslip without Save', async () => {
		const { find } = await editing({ run: { month: '2026-11', status: 'approved', rows: [row()] } });
		expect(text(find('h5.mb-1 + small'))).toBe('pe_not_draft');
		expect(find<HTMLButtonElement>('#pe_save')?.disabled).toBe(true);
	});

	it('works nothing out without the person, the rules in force, or the row', async () => {
		const stranger = await editing({ employees: [] });
		expect([stranger.page.lines(), stranger.page.byRules(), stranger.page.checks()]).toEqual([null, null, []]);
		expect(text(stranger.find('h5.mb-1'))).toBe('e1 · November 2026');
		expect([stranger.page.rule('basic'), stranger.page.now('pf'), stranger.page.inWords()]).toEqual([
			0,
			0,
			stranger.page.inWords(),
		]);
		expect([stranger.find('#pe_gross'), stranger.find<HTMLButtonElement>('#pe_save')?.disabled]).toEqual([
			null,
			true,
		]);
		const noRules = await editing({ versions: [] });
		expect(noRules.page.lines()).toBeNull();
		const noRow = await editing({ run: { month: '2026-11', status: 'draft', rows: [] } });
		expect([noRow.page.row(), noRow.page.base(), noRow.page.edits().heads]).toEqual([null, null, {}]);
		const noMonth = await editing({ params: {} });
		expect([noMonth.page.month(), noMonth.page.employeeId(), noMonth.gateway.run.mock.calls.length]).toEqual([
			'',
			'',
			0,
		]);
	});

	it('lists the month’s Sales commission on its own row, and works the State’s tax without what it does not count', async () => {
		const commission = {
			earnedPaise: 50_000,
			deductionPaise: 0,
			counts: { pf: false, esi: false, pt: false, minimumWages: false },
		};
		const paid = row({ grossPaise: 2_050_000, commission });
		expect(keptEarnings(paid, undefined)).toEqual([
			{ id: 'commission', word: 'payroll_head_sales_commission', params: {}, paise: 50_000 },
		]);
		const { page } = await editing({ run: { month: '2026-11', status: 'draft', rows: [paid] } });
		// The rules' own pay is ₹20,000 once the commission is left out, so the run's own tax stands.
		expect(page.lines()?.ptPaise).toBe(15_000);
	});

	it('works the year’s tax again on the pay as edited, by the income-tax rules in force', async () => {
		// A flat 10% of the year's pay, no deduction or cess, over the twelve months still to come.
		const incomeTax = {
			newSlabs: [{ upToPaise: null, ratePct: 10 }],
			newStandardDeductionPaise: 0,
			newRebateUpToPaise: 0,
			newSurcharge: [],
			cessPct: 0,
		};
		const year = {
			input: {
				regime: 'new',
				ageBand: 'below60',
				salaryPaise: 24_000_000,
				hraPaise: 0,
				basicDaPaise: 0,
				pfPaise: 0,
				professionalTaxPaise: 0,
				rentPaise: 0,
				metro: false,
				s80cPaise: 0,
				s80dPaise: 0,
				homeLoanInterestPaise: 0,
			},
			deductedBeforePaise: 0,
			monthsLeft: 12,
		};
		// Edited before, so the payslip by the rules is kept with the working behind its TDS.
		const byRules = { ...rulesOf(row({ tdsPaise: 200_000 })), tax: year };
		const run = { month: '2026-11', status: 'draft', rows: [row({ byRules })] };
		const { page } = await editing({ run, versions: [version({ incomeTax })] });
		expect(page.lines()?.tdsPaise).toBe(200_000);
		// ₹1,200 more this month is ₹120 more tax for the year, ₹10 of it this month.
		page.setLine('basic', 11_200);
		expect(page.lines()?.tdsPaise).toBe(201_000);
		// With no income-tax rules in the version, the run's own TDS stands.
		const { page: without } = await editing({ run });
		without.setLine('basic', 11_200);
		expect(without.lines()?.tdsPaise).toBe(200_000);
	});

	it('charges no State tax on a changed gross for a row with no State, or a version without States', async () => {
		const noState = await editing({
			run: { month: '2026-11', status: 'draft', rows: [row({ stateCode: undefined })] },
		});
		expect(noState.page.stateRules()).toBeNull();
		expect(noState.page.lines()?.ptPaise).toBe(15_000);
		noState.page.setLine('basic', 11_000);
		expect(noState.page.lines()?.ptPaise).toBe(0);
		const noStates = await editing({ versions: [version({ states: undefined })] });
		expect(noStates.page.stateRules()).toBeNull();
	});
});

describe('the day the pay was revised from (K1)', () => {
	const joined = { from: '2017-01-16' };
	it('takes the earliest revision dated inside the months the arrears are for, never the joining pay', () => {
		const history = [joined, { from: '2026-11-15' }, { from: '2026-10-01' }];
		expect(revisedFrom(history, [{ month: '2026-11' }, { month: '2026-10' }])).toBe('2026-10-01');
		expect(revisedFrom(history, [{ month: '2026-11' }])).toBe('2026-11-15');
	});

	it('falls back to the latest revision before those months, else to none', () => {
		const history = [joined, { from: '2026-04-01' }, { from: '2026-08-01' }];
		expect(revisedFrom(history, [{ month: '2026-10' }])).toBe('2026-08-01');
		expect(revisedFrom([joined, { from: '2026-12-01' }], [{ month: '2026-10' }])).toBeNull();
		expect(revisedFrom([joined], [{ month: '2026-10' }])).toBeNull();
		expect(revisedFrom(undefined, [{ month: '2026-10' }])).toBeNull();
		expect(revisedFrom(history, [])).toBeNull();
		expect(revisedFrom(history, undefined)).toBeNull();
	});
});

describe('the lines the run kept (K1)', () => {
	const history = [{ from: '2017-01-16' }, { from: '2026-11-01' }];
	it('lists arrears with the day the pay was revised from, and each extra working day once, in day order', () => {
		const kept = keptEarnings(
			row({
				arrearsPaise: 98_400,
				arrearsFor: [{ month: '2026-11', paise: 98_400 }],
				extraDayPaise: 300_000,
				extraDays: [
					{ day: '2026-12-27', reason: 'Christmas week', paise: 100_000 },
					{ day: '2026-12-20', reason: 'Wedding sale', paise: 150_000 },
					{ day: '2026-12-20', reason: 'Wedding sale, the evening', paise: 50_000 },
				],
			}),
			history,
		);
		// The dates keep to one line (no-break spaces), as the brief's picture wraps the words before them.
		expect(kept).toEqual([
			{ id: 'arrears', word: 'pe_kept_arrears', params: { date: '1\u00a0Nov\u00a02026' }, paise: 98_400 },
			{
				id: 'extra_2026-12-20',
				word: 'pe_kept_extra_day',
				params: { day: 'Sun,\u00a020\u00a0Dec' },
				paise: 200_000,
			},
			{
				id: 'extra_2026-12-27',
				word: 'pe_kept_extra_day',
				params: { day: 'Sun,\u00a027\u00a0Dec' },
				paise: 100_000,
			},
		]);
	});

	it('names arrears and extra-day pay in their own words when the history or the days are not kept', () => {
		expect(keptEarnings(row({ arrearsPaise: 98_400, extraDayPaise: 109_677 }), undefined)).toEqual([
			{ id: 'arrears', word: 'payroll_head_arrears', params: {}, paise: 98_400 },
			{ id: 'extra_day', word: 'att_cal_kind_extra', params: {}, paise: 109_677 },
		]);
		expect(keptEarnings(row(), history)).toEqual([]);
	});

	it('gives extra days topped up with a rise’s arrears a row of their own, naming the days (XA-D3, 3 Dec 2026)', () => {
		expect(
			keptEarnings(
				row({
					arrearsPaise: 200_000,
					arrearsExtraPaise: 6_666,
					arrearsExtraDays: [
						{ month: '2026-11', day: '2026-11-15', paise: 6_000 },
						{ month: '2026-11', day: '2026-11-15', paise: 666 },
					],
				}),
				undefined,
			),
		).toEqual([
			{ id: 'arrears', word: 'payroll_head_arrears', params: {}, paise: 200_000 },
			{
				id: 'arrears_extra',
				word: 'pe_kept_arrears_extra',
				params: { days: 'Sun,\u00a015\u00a0Nov' },
				paise: 6_666,
			},
		]);
		// A top-up alone, kept without its days, is one row in the head's own word.
		expect(keptEarnings(row({ arrearsExtraPaise: 6_666 }), undefined)).toEqual([
			{ id: 'arrears_extra', word: 'payroll_head_arrears_extra', params: {}, paise: 6_666 },
		]);
	});

	it('shows them read-only under the heads, with a lock named on hover and the note, and the welfare fund under the deductions', async () => {
		const kept = row({
			grossPaise: 2_208_077,
			netPaise: 1_754_477,
			arrearsPaise: 98_400,
			arrearsFor: [{ month: '2026-11', paise: 98_400 }],
			extraDayPaise: 109_677,
			extraDays: [{ day: '2026-12-20', reason: 'Wedding sale', paise: 109_677 }],
			lwfEmployeePaise: 300,
		});
		const { page, find, fixture } = await editing({
			run: { month: '2026-12', status: 'draft', rows: [kept] },
			employees: [{ ...ASHA, salaryHistory: history }],
			params: { month: '2026-12', employeeId: 'e1' },
		});
		expect(page.kept().map((k) => k.id)).toEqual(['arrears', 'extra_2026-12-20']);
		expect(page.keptLwf()).toBe(300);
		const arrears = find('#pe_kept_arrears');
		expect(text(arrears?.querySelector('td'))).toBe('pe_kept_arrears');
		expect(text(arrears?.querySelector('td.text-end'))).toBe(page.money(98_400));
		const box = arrears?.querySelector('input') as HTMLInputElement;
		expect([box.disabled, box.value]).toEqual([true, '984']);
		expect(arrears?.querySelector('i.ri-lock-line')?.getAttribute('title')).toBe('pe_kept_lock');
		expect((find('#pe_kept_extra_2026-12-20')?.querySelector('input') as HTMLInputElement).value).toBe('1096.77');
		expect(text(find('#pe_kept_note'))).toBe('pe_kept_note');
		const lwf = find('#pe_kept_lwf');
		expect(text(lwf?.querySelector('td'))).toBe('payroll_deduct_lwf');
		expect((lwf?.querySelector('input') as HTMLInputElement).value).toBe('3');
		expect(lwf?.querySelector('i.ri-lock-line')?.getAttribute('title')).toBe('pe_kept_lock');
		// The rows sit between the heads and the lines added, in the earnings table.
		const ids = [...fixture.nativeElement.querySelectorAll('table')[0].querySelectorAll('tbody tr')].map(
			(tr: HTMLElement) => tr.id,
		);
		expect(ids.slice(-3)).toEqual(['pe_kept_arrears', 'pe_kept_extra_2026-12-20', 'pe_kept_note']);
	});

	it('shows no kept rows, no note and no welfare fund when the run kept none, or before the row is read', async () => {
		const { page, find } = await editing();
		expect([page.kept(), page.keptLwf(), find('#pe_kept_note'), find('#pe_kept_lwf')]).toEqual([[], 0, null, null]);
		const noRow = await editing({ run: { month: '2026-11', status: 'draft', rows: [] } });
		expect([noRow.page.kept(), noRow.page.keptLwf()]).toEqual([[], 0]);
		const stranger = await editing({
			employees: [],
			run: { month: '2026-11', status: 'draft', rows: [row({ arrearsPaise: 1_000, arrearsFor: [] })] },
		});
		expect(stranger.page.kept()).toEqual([
			{ id: 'arrears', word: 'payroll_head_arrears', params: {}, paise: 1_000 },
		]);
	});
});

describe('a payslip with income tax, edited for the first time', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	/**
	 * ₹1,50,000 a month (basic 90,000, HRA 40,000, special 20,000), new regime. The year's ₹18,00,000 less ₹75,000 is
	 * ₹17,25,000: tax 20,000 + 40,000 + 60,000 + 25,000 = ₹1,45,000, ₹1,50,800 with cess. ₹88,300 was deducted from
	 * April to October, so ₹62,500 over the five months left is ₹12,500. The API's own test works the same payslip.
	 */
	const tax = {
		regime: 'new',
		yearSalaryPaise: 180_000_000,
		deductionsPaise: 7_500_000,
		taxablePaise: 172_500_000,
		yearTaxPaise: 15_080_000,
		deductedBeforePaise: 8_830_000,
		monthsLeft: 5,
		input: {
			regime: 'new',
			ageBand: 'below_60',
			salaryPaise: 180_000_000,
			hraPaise: 48_000_000,
			basicDaPaise: 108_000_000,
			pfPaise: 2_160_000,
			professionalTaxPaise: 240_000,
			rentPaise: 0,
			metro: false,
			s80cPaise: 0,
			s80dPaise: 0,
			homeLoanInterestPaise: 0,
		},
	};
	const incomeTax = {
		newSlabs: [
			{ upToPaise: 40_000_000, ratePct: 0 },
			{ upToPaise: 80_000_000, ratePct: 5 },
			{ upToPaise: 120_000_000, ratePct: 10 },
			{ upToPaise: 160_000_000, ratePct: 15 },
			{ upToPaise: 200_000_000, ratePct: 20 },
			{ upToPaise: null, ratePct: 30 },
		],
		newStandardDeductionPaise: 7_500_000,
		newRebateUpToPaise: 120_000_000,
		newSurcharge: [],
		cessPct: 4,
	};
	const paid = row({
		grossPaise: 15_000_000,
		pfWagesPaise: 9_000_000,
		pfEmployeePaise: 180_000,
		pfEmployerPaise: 180_000,
		epsPaise: 125_000,
		esiEmployeePaise: 0,
		esiEmployerPaise: 0,
		ptPaise: 20_000,
		tdsPaise: 1_250_000,
		advancePaise: 0,
		netPaise: 13_550_000,
		headsPaise: { basic: 9_000_000, hra: 4_000_000, special: 2_000_000 },
		tax,
	});

	it('keeps the year behind the tax with the payslip by the rules, as the API keeps it', () => {
		expect(rulesOf(paid).tax).toEqual(tax);
		expect('tax' in rulesOf(row())).toBe(false);
	});

	it('shows the tax and the net the API saves when the basic is raised by ₹10,000', async () => {
		const { page, find, enter } = await editing({
			run: { month: '2026-11', status: 'draft', rows: [paid] },
			employees: [{ ...ASHA, esiOn: false }],
			versions: [version({ incomeTax })],
		});
		expect(page.lines()).toMatchObject({ grossPaise: 15_000_000, tdsPaise: 1_250_000, netPaise: 13_550_000 });
		await enter(find('#pe_line_basic'), '100000');
		// ₹17,35,000 taxable: ₹1,47,000, ₹1,52,880 with cess; less ₹88,300 is ₹64,580, ₹12,916 a month.
		expect(page.lines()).toMatchObject({
			grossPaise: 16_000_000,
			pfEmployeePaise: 180_000,
			ptPaise: 20_000,
			tdsPaise: 1_291_600,
			netPaise: 14_508_400,
		});
		expect(find('#pe_line_tds')?.value).toBe('12916');
		expect(text(find('#pe_net'))).toBe(`${page.money(13_550_000)} → ${page.money(14_508_400)}`);
		// By the rules, the tax stays what the run deducted.
		expect(page.rule('tds')).toBe(1_250_000);
	});
});
