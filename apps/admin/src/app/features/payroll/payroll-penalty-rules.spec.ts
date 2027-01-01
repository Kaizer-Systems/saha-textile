import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList } from '@shared/ui/select/select.testing';

import {
	PayrollRulesPage,
	nextKey,
	starterRule,
	startingForm,
	stateToForm,
	stateToWrite,
	stepWith,
	type FormPenaltyRule,
} from './payroll-rules-page';

import type { PayrollRulesVersion, StatePayrollRules } from '@saha-textile/contracts';

/**
 * Penalty rules per State in Payroll rules (brief 26 PN1): rule sets, each rule's If (what it counts and for whom),
 * Then and Else if (its steps), and Try it on days of this month.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const LOCATIONS = [
	{ id: 'loc_b', name: 'Barasat', shortCode: 'BRS', active: true, stateCode: '19' },
	{ id: 'loc_s', name: 'Sodepur', shortCode: 'SDP', active: true, stateCode: '19' },
];

/** West Bengal's leave types: earned leave switched off, so penalties take casual leave first. */
const LEAVE = [
	{ key: 'EL', name: 'Earned leave', paid: 'full', active: false, rules: [] },
	{ key: 'CL', name: 'Casual leave', paid: 'full', active: true, rules: [] },
] as unknown as StatePayrollRules['leaveTypes'];
type Step = FormPenaltyRule['steps'][number];
const LEAVE_STEP: Step = {
	count: 3,
	window: { kind: 'in_a_row' },
	action: { kind: 'leave', leaveKey: 'CL', days: 1, thenWithoutPay: true },
};

const state = (stateCode: string, over: Partial<StatePayrollRules> = {}): StatePayrollRules => ({
	stateCode,
	ptFrequency: 'monthly',
	ptSlabs: [{ upToPaise: null, taxPaise: 20_000 }],
	ptMonths: [],
	ptDueDay: 21,
	lwfEmployeePaise: 300,
	lwfEmployerPaise: 1_500,
	lwfMonths: [6, 12],
	lwfDueDay: 15,
	...over,
});
const version = (states: StatePayrollRules[], over: Record<string, unknown> = {}) =>
	({
		id: 'v5',
		from: '2026-04-01',
		note: '',
		builtIn: false,
		createdBy: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		pfRatePct: 12,
		pfWageCapPaise: 1_500_000,
		epsRatePct: 8.33,
		epsCapPaise: 1_500_000,
		esiEmployeePct: 0.75,
		esiEmployerPct: 3.25,
		esiGrossLimitPaise: 2_100_000,
		ptSlabs: [{ upToPaise: null, taxPaise: 20_000 }],
		maxDeductionPct: 50,
		pfAdminPct: 0.5,
		pfAdminMinPaise: 50_000,
		edliPct: 0.5,
		pfHeadcount: 20,
		esiHeadcount: 10,
		bonusHeadcount: 20,
		bonusWarnAt: 18,
		gratuityHeadcount: 10,
		gratuityDaysPerYear: 15,
		gratuityMonthDays: 26,
		lwfEmployeePaise: 300,
		lwfEmployerPaise: 1_500,
		lwfMonths: [6, 12],
		pfDueDay: 15,
		esiDueDay: 15,
		ptDueDay: 21,
		lwfDueDay: 15,
		states,
		...over,
	}) as unknown as PayrollRulesVersion;

async function editing(options: { version?: PayrollRulesVersion; locations?: unknown } = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.pn-test-modal').forEach((node) => node.remove());
	const views: EmbeddedViewRef<unknown>[] = [];
	TestBed.configureTestingModule({
		imports: [
			PayrollRulesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits('2026-11-26').provider,
			{
				provide: PayrollGateway,
				useValue: {
					rules: vi.fn(() =>
						of([options.version ?? version([state('19', { leaveTypes: LEAVE }), state('27')])]),
					),
					ptYearCap: vi.fn(() => of({ capINR: 2_500 })),
					addRules: vi.fn(),
				},
			},
			{
				provide: LocationsGateway,
				useValue: {
					list: vi.fn(() => (options.locations === null ? NEVER : of(options.locations ?? LOCATIONS))),
				},
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.lock']) } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'pn-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(PayrollRulesPage);
	fixture.detectChanges();
	await settle(fixture);
	(fixture.nativeElement.querySelector('#rules_add') as HTMLButtonElement).click();
	const redraw = async () => {
		views[0]?.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		views[0]?.detectChanges();
	};
	await redraw();
	return { page: fixture.componentInstance, redraw };
}

const modal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
	document.querySelector(`.pn-test-modal ${selector}`) as T | null;
const enter = async (redraw: () => Promise<void>, box: Element | null | undefined, value: string) => {
	if (isList(box)) choose(box, value);
	else {
		(box as HTMLInputElement).value = value;
		box?.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
	}
	await redraw();
};
const click = async (redraw: () => Promise<void>, target: Element | null | undefined) => {
	(target as HTMLElement).click();
	await redraw();
};
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();

describe('a penalty rule’s parts (PN1)', () => {
	it('names the next free key, skipping those taken', () => {
		expect([nextKey('P', []), nextKey('P', ['P1']), nextKey('R', ['R2', 'R1']), nextKey('R', ['R2'])]).toEqual([
			'P1',
			'P2',
			'R3',
			'R3',
		]);
	});

	it('starts a rule at late by over 15 minutes three days running for half a day of leave, a warning at two', () => {
		expect(starterRule('R1', 'CL')).toEqual({
			key: 'R1',
			name: '',
			active: true,
			counts: { events: ['late'], minutes: 15 },
			when: [],
			steps: [
				{
					count: 3,
					window: { kind: 'in_a_row' },
					action: { kind: 'leave', leaveKey: 'CL', days: 0.5, thenWithoutPay: true },
				},
				{ count: 2, window: { kind: 'in_a_row' }, action: { kind: 'warning' } },
			],
			restart: true,
		});
	});

	it('changes a step’s count and span: days keep their number or start at seven, and a number only for days', () => {
		const days: Step = { ...LEAVE_STEP, window: { kind: 'days', n: 10 } };
		expect(stepWith(LEAVE_STEP, { window: 'days' }, 'CL').window).toEqual({ kind: 'days', n: 7 });
		expect(stepWith(days, { window: 'days' }, 'CL').window).toEqual({ kind: 'days', n: 10 });
		for (const kind of ['in_a_row', 'month', 'year'])
			expect(stepWith(days, { window: kind }, 'CL').window).toEqual({ kind });
		expect(stepWith(days, { n: '14' }, 'CL').window).toEqual({ kind: 'days', n: 14 });
		expect(stepWith(days, { n: 'one' }, 'CL').window).toEqual({ kind: 'days', n: 2 });
		expect(stepWith(LEAVE_STEP, { n: '14' }, 'CL').window).toEqual({ kind: 'in_a_row' });
		expect([
			stepWith(LEAVE_STEP, { count: '4.6' }, 'CL').count,
			stepWith(LEAVE_STEP, { count: 0 }, 'CL').count,
			stepWith(LEAVE_STEP, {}, 'CL'),
		]).toEqual([5, 1, LEAVE_STEP]);
	});

	it('changes a step’s action: a warning, days without pay, or leave of the first type, keeping the days', () => {
		const warning: Step = { ...LEAVE_STEP, action: { kind: 'warning' } };
		const lop: Step = { ...LEAVE_STEP, action: { kind: 'without_pay', days: 2 } };
		expect(stepWith(LEAVE_STEP, { action: 'warning' }, 'CL').action).toEqual({ kind: 'warning' });
		expect(stepWith(LEAVE_STEP, { action: 'without_pay' }, 'CL').action).toEqual({ kind: 'without_pay', days: 1 });
		expect(stepWith(warning, { action: 'without_pay' }, 'CL').action).toEqual({ kind: 'without_pay', days: 0.5 });
		expect(stepWith(lop, { action: 'leave' }, 'SL').action).toEqual({
			kind: 'leave',
			leaveKey: 'SL',
			days: 2,
			thenWithoutPay: true,
		});
		expect(stepWith(LEAVE_STEP, { leaveKey: 'SL', days: '1.3', thenWithoutPay: false }, 'CL').action).toEqual({
			kind: 'leave',
			leaveKey: 'SL',
			days: 1.5,
			thenWithoutPay: false,
		});
		expect(stepWith(LEAVE_STEP, { days: 0 }, 'CL').action).toMatchObject({ days: 0.5 });
		expect(stepWith(lop, { days: '3' }, 'CL').action).toEqual({ kind: 'without_pay', days: 3 });
		expect([stepWith(lop, { count: 2 }, 'CL').action, stepWith(warning, { days: 1 }, 'CL').action]).toEqual([
			lop.action,
			warning.action,
		]);
	});

	it('carries a State’s rule sets through its form only when it has some', () => {
		const sets = [{ key: 'P1', name: 'Shop floor', isDefault: true, rules: [starterRule('R1', 'CL')] }];
		const form = stateToForm(state('19', { penaltySets: sets }));
		expect(form.penaltySets).toEqual(sets);
		expect(form.penaltySets[0]).not.toBe(sets[0]);
		expect(stateToWrite(form).penaltySets).toEqual(sets);
		expect(stateToForm(state('19')).penaltySets).toEqual([]);
		expect(stateToWrite(stateToForm(state('19')))).not.toHaveProperty('penaltySets');
		expect(startingForm('19', undefined).penaltySets).toEqual([]);
	});
});

describe('penalty rules in the add-a-version pop-up (PN1)', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'));
	});
	afterEach(() => vi.useRealTimers());

	const opened = async () => {
		const harness = await editing();
		harness.page.stateSection.set('penalty');
		await harness.redraw();
		return harness;
	};
	const sets = (page: PayrollRulesPage) => page.picked()?.penaltySets ?? [];
	const rule = (page: PayrollRulesPage, i = 0) => page.openPenaltySet()?.rules[i] as FormPenaltyRule;

	it('adds rule sets on their own chip, the first the default and open, each with a starting rule', async () => {
		const { page, redraw } = await opened();
		const chip = modal<HTMLButtonElement>('#pr_section_penalty') as HTMLButtonElement;
		expect([chip.classList.contains('btn-theme'), modal('#pr_pt_freq')]).toEqual([true, null]);
		await click(redraw, modal('#pr_pn_add_set'));
		expect(sets(page)).toEqual([{ key: 'P1', name: '', isDefault: true, rules: [starterRule('R1', 'CL')] }]);
		expect(page.penaltyOpen()).toBe('P1');
		await click(redraw, modal('#pr_pn_add_set'));
		expect(sets(page).map((x) => [x.key, x.isDefault])).toEqual([
			['P1', true],
			['P2', false],
		]);
		await enter(redraw, modal('#pr_pn_set_name_P1'), 'Shop floor');
		await click(redraw, modal('#pr_pn_default_P2'));
		expect(sets(page).map((x) => [x.name, x.isDefault])).toEqual([
			['Shop floor', false],
			['', true],
		]);
		await click(redraw, modal('#pr_pn_open_P1'));
		expect(page.penaltyOpen()).toBe('P1');
		await click(redraw, modal('#pr_pn_open_P1'));
		expect([page.penaltyOpen(), page.openPenaltySet()]).toEqual(['', null]);
		await click(redraw, modal('#pr_pn_open_P2'));
		await click(redraw, modal('#pr_pn_remove_P1'));
		expect([sets(page).map((x) => x.key), page.penaltyOpen()]).toEqual([['P2'], 'P2']);
		await click(redraw, modal('#pr_pn_remove_P2'));
		expect([sets(page), page.penaltyOpen()]).toEqual([[], '']);
	});

	it('starts a State without leave types on casual leave, and changes nothing without a State or a set open', async () => {
		const { page } = await opened();
		page.stateAt.set(1);
		page.addPenaltySet();
		expect(rule(page).steps[0]?.action).toMatchObject({ leaveKey: 'CL' });
		page.addPenaltyRule();
		page.setPenaltyStep(1, 0, { action: 'leave' });
		expect(rule(page, 1).steps[0]?.action).toMatchObject({ kind: 'leave', leaveKey: 'CL' });
		page.penaltyOpen.set('');
		page.addPenaltyRule();
		page.stateAt.set(9);
		page.addPenaltySet();
		page.setPenaltySet('P1', { name: 'X' });
		expect(page.form()?.states.map((s) => s.penaltySets.length)).toEqual([0, 1]);
	});

	it('names, switches, adds and removes rules, and sets what each counts and from how many minutes', async () => {
		const { page, redraw } = await opened();
		await click(redraw, modal('#pr_pn_add_set'));
		await enter(redraw, modal('#pr_pn_rule_name_0'), 'Late three days running');
		const on = modal<HTMLInputElement>('#pr_pn_rule_on_0') as HTMLInputElement;
		expect(on.checked).toBe(true);
		await click(redraw, on);
		await enter(redraw, modal('#pr_pn_minutes_0'), '7.6');
		await click(redraw, modal('#pr_pn_restart_0'));
		expect(rule(page)).toMatchObject({
			name: 'Late three days running',
			active: false,
			restart: false,
			counts: { events: ['late'], minutes: 8 },
		});
		page.setPenaltyRule(0, { minutes: -3 });
		expect(rule(page).counts.minutes).toBe(0);
		page.setPenaltyRule(0, { minutes: 'lots' });
		expect(rule(page).counts.minutes).toBe(0);
		await click(redraw, modal('#pr_pn_ev_0_early_out'));
		await click(redraw, modal('#pr_pn_ev_0_late'));
		expect(rule(page).counts.events).toEqual(['early_out']);
		// The last thing counted stays.
		await click(redraw, modal('#pr_pn_ev_0_early_out'));
		expect(rule(page).counts.events).toEqual(['early_out']);
		await click(redraw, modal('#pr_pn_add_rule'));
		expect(page.openPenaltySet()?.rules.map((r) => r.key)).toEqual(['R1', 'R2']);
		await click(redraw, modal('#pr_pn_rule_remove_0'));
		expect(page.openPenaltySet()?.rules.map((r) => r.key)).toEqual(['R2']);
	});

	it('builds the steps: count, span with its days, action with its days, leave type and pay after', async () => {
		const { page, redraw } = await opened();
		await click(redraw, modal('#pr_pn_add_set'));
		await enter(redraw, modal('#pr_pn_count_0_0'), '4');
		await enter(redraw, modal('#pr_pn_window_0_0'), 'days');
		await enter(redraw, modal('#pr_pn_n_0_0'), '14');
		await enter(redraw, modal('#pr_pn_days_0_0'), '1');
		await enter(redraw, modal('#pr_pn_leave_0_0'), 'EL');
		await click(redraw, modal('#pr_pn_then_lop_0_0'));
		expect(rule(page).steps[0]).toEqual({
			count: 4,
			window: { kind: 'days', n: 14 },
			action: { kind: 'leave', leaveKey: 'EL', days: 1, thenWithoutPay: false },
		});
		await enter(redraw, modal('#pr_pn_action_0_1'), 'without_pay');
		expect([rule(page).steps[1]?.action, modal('#pr_pn_leave_0_1'), modal('#pr_pn_n_0_1')]).toEqual([
			{ kind: 'without_pay', days: 0.5 },
			null,
			null,
		]);
		await click(redraw, modal('#pr_pn_step_add_0'));
		expect([rule(page).steps.length, modal('#pr_pn_days_0_2')]).toEqual([3, null]);
		await click(redraw, modal('#pr_pn_step_remove_0_2'));
		await click(redraw, modal('#pr_pn_step_remove_0_1'));
		expect([rule(page).steps.length, modal('#pr_pn_step_remove_0_0')]).toEqual([1, null]);
		page.removePenaltyStep(0, 0);
		expect(rule(page).steps.length).toBe(1);
	});

	it('holds a rule to stores by name or short code, or to other fields as typed', async () => {
		const { page, redraw } = await opened();
		await click(redraw, modal('#pr_pn_add_set'));
		await click(redraw, modal('#pr_pn_cond_add_0'));
		await click(redraw, modal('#pr_pn_cond_add_0'));
		expect(rule(page).when).toEqual([
			{ field: 'designation', values: [] },
			{ field: 'designation', values: [] },
		]);
		await enter(redraw, modal('#pr_pn_cond_values_0_0'), ' Cashier , , Helper ');
		await enter(redraw, modal('#pr_pn_cond_field_0_1'), 'locationId');
		await enter(redraw, modal('#pr_pn_cond_values_0_1'), 'barasat, SDP, Nowhere');
		expect(rule(page).when).toEqual([
			{ field: 'designation', values: ['Cashier', 'Helper'] },
			{ field: 'locationId', values: ['loc_b', 'loc_s', 'Nowhere'] },
		]);
		expect(modal<HTMLInputElement>('#pr_pn_cond_values_0_1')?.value).toBe('Barasat, Sodepur, Nowhere');
		expect(page.conditionText({ field: 'designation', values: ['loc_b'] })).toBe('loc_b');
		page.setPenaltyCondition(0, 0, { field: 'locationId', values: 'Sodepur' });
		expect(rule(page).when[0]).toEqual({ field: 'locationId', values: ['loc_s'] });
		await click(redraw, modal('#pr_pn_cond_remove_0_0'));
		expect(rule(page).when.map((c) => c.field)).toEqual(['locationId']);
	});

	it('reads stores typed as typed before the stores are read', async () => {
		const { page } = await editing({ locations: null });
		page.stateSection.set('penalty');
		page.addPenaltySet();
		page.addPenaltyCondition(0);
		page.setPenaltyCondition(0, 0, { field: 'locationId', values: 'Barasat' });
		expect([rule(page).when[0]?.values, page.conditionText(rule(page).when[0] as never)]).toEqual([
			['Barasat'],
			'Barasat',
		]);
	});

	it('tries the open set on days of this month late or leaving early, ignoring what is not a day', async () => {
		const { page, redraw } = await opened();
		expect(page.tryPenalties()).toEqual([]);
		await click(redraw, modal('#pr_pn_add_set'));
		expect(text(modal('#pr_pn_try_result'))).toBe('pn_try_nothing');
		await enter(redraw, modal('#pr_pn_try_late'), '3, 4, 5, x, 0, 32');
		await enter(redraw, modal('#pr_pn_try_early'), '6');
		const tried = page.tryPenalties();
		expect(tried.length).toBeGreaterThan(0);
		expect(tried.every((p) => p.on.startsWith('2026-11-'))).toBe(true);
		expect(modal('#pr_pn_try_result')?.querySelectorAll('li')).toHaveLength(tried.length);
	});

	it('holds Save while a rule set or a rule has no name', async () => {
		const { page, redraw } = await opened();
		const save = [...document.querySelectorAll('.pn-test-modal button')].find(
			(b) => text(b) === 'payroll_rules_save',
		) as HTMLButtonElement;
		expect([page.unnamedPenalty(), save.disabled]).toEqual([false, false]);
		await click(redraw, modal('#pr_pn_add_set'));
		expect([page.unnamedPenalty(), save.disabled]).toEqual([true, true]);
		await enter(redraw, modal('#pr_pn_set_name_P1'), 'Shop floor');
		expect(page.unnamedPenalty()).toBe(true);
		await enter(redraw, modal('#pr_pn_rule_name_0'), 'Late three days running');
		expect([page.unnamedPenalty(), save.disabled]).toEqual([false, false]);
		page.form.set(null);
		expect(page.unnamedPenalty()).toBe(false);
	});

	it('changes only the open set’s rules, leaving the other sets as they were', async () => {
		const { page } = await opened();
		page.addPenaltySet();
		page.addPenaltySet();
		page.setPenaltyRule(0, { name: 'Left early twice' });
		expect(sets(page).map((x) => x.rules[0]?.name)).toEqual(['', 'Left early twice']);
	});
});
