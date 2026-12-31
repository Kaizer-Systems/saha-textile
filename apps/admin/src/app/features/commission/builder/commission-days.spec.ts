import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { CommissionRuleSetBody } from '@saha-textile/contracts';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { CommissionPicks } from '@core/commission/commission-picks';
import { CommissionGateway } from '@core/commission/commission.gateway';
import { dayLimits, pickDay, pickRange, rangeSaid, refusedDay, writeInto } from '@core/date-rules/day-limits.testing';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CategoryService } from '@data-access/services/category.service';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { CommissionRuleBuilder } from './commission-rule-builder';
import { CrbGroup } from './crb-group';
import { CrbTry } from './crb-try';
import en from '../../../../../public/assets/i18n/en.json';

import type { CommissionConditionGroup } from '@saha-textile/contracts';

/** The days of the commission rules (date rules, Part 9): in force from and to, a condition's days, and the tried sale's. */

const TODAY = '2026-12-26';
const words = TranslocoTestingModule.forRoot({
	langs: { en },
	translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
	preloadLangs: true,
});
const page = <C>(fixture: ComponentFixture<C>) => {
	const shown = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	const at = <T extends HTMLElement>(id: string) =>
		(fixture.nativeElement as HTMLElement).querySelector(`#${id}`) as T;
	const pick = async (id: string, day: string) => {
		pickDay(at(id), day);
		await shown();
	};
	const pickBoth = async (id: string, from: string, to = '') => {
		pickRange(at(id), from, to);
		await shown();
	};
	return { shown, at, pick, pickBoth };
};

it('takes a version’s days within the planning horizon, and makes none live with a day that can’t be used', async () => {
	const live = { from: '2026-04-01', to: null };
	const draft = CommissionRuleSetBody.parse({
		steps: [{ id: 's', node: { kind: 'result', id: 'r', result: { kind: 'nothing' } } }],
		inForce: live,
	});
	const ruleSet = { id: 'crs_1', name: 'Puja', description: '', use: 'counter', kind: 'own', testSales: [] };
	const detail = {
		ruleSet: { ...ruleSet, activeVersion: 1, revision: 3, draft },
		usedAt: [],
		usage: { exceptionIds: [] },
		versions: [{ version: 1, inForce: live }],
	};
	const save = vi.fn((_id: string, _body: unknown) => of({ ...detail, ruleSet: { ...detail.ruleSet, revision: 4 } }));
	const late = refusedDay('commissionRule.to', '2099-10-20', 'beyond_horizon', { last: '2027-12-26' });
	const activate = vi.fn(() => throwError(() => late));
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const gateway = {
		ruleSet: () => of(detail),
		where: () => of({ shops: [], designations: [], settings: { enabled: true } }),
		save,
		activate,
	};
	const paramMap = convertToParamMap({ id: 'crs_1' });
	TestBed.configureTestingModule({
		imports: [words],
		providers: [
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: of(paramMap), snapshot: { paramMap } } },
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			dayLimits(TODAY, { last: { on: '2027-12-26', why: 'beyond_horizon' } }).provider,
			{ provide: CommissionGateway, useValue: gateway },
			{ provide: PayrollGateway, useValue: {} },
			{ provide: CategoryService, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['payroll.edit', 'payroll.post']) } },
		],
	});
	TestBed.overrideComponent(CommissionRuleBuilder, {
		set: {
			imports: [TranslocoTestingModule, FormsModule, RangeBox],
			schemas: [NO_ERRORS_SCHEMA],
			providers: [{ provide: CommissionPicks, useValue: { follow: () => undefined, kindOf: () => null } }],
		},
	});
	const fixture = TestBed.createComponent(CommissionRuleBuilder);
	const builder = fixture.componentInstance;
	const { shown, at, pickBoth } = page(fixture);
	await shown();
	expect(rangeSaid(at('scm_in_force'))).toEqual({ days: 'From 1 Apr 2026, no end', times: [], why: undefined });

	await pickBoth('scm_in_force', '2026-04-01', '2099-10-20');
	expect(rangeSaid(at('scm_in_force')).why).toContain('In force to 20 Oct 2099 is further ahead');
	expect(at<HTMLButtonElement>('scm_save_activate').disabled).toBe(true);
	await builder.confirmActivate();
	await builder.activate();
	expect(save).not.toHaveBeenCalled();
	// A draft may keep it.
	expect(at<HTMLButtonElement>('scm_save_draft').disabled).toBe(false);
	await pickBoth('scm_in_force', '2026-04-01', '2027-10-20');
	expect(at<HTMLButtonElement>('scm_save_activate').disabled).toBe(false);
	// The API's own refusal, for a day that was sent past the page.
	await builder.activate();
	expect(save.mock.lastCall?.[1]).toMatchObject({ draft: { inForce: { from: '2026-04-01', to: '2027-10-20' } } });
	expect(notifier.showError).toHaveBeenCalledWith(
		expect.stringContaining('In force to 20 Oct 2099 is further ahead than your planning horizon'),
	);
	await pickBoth('scm_in_force', '');
	expect(builder.body().inForce).toMatchObject({ from: null, to: null });
});

it('picks the days a condition names, any at all, and asks for no limits before a calendar opens', async () => {
	const { asked, provider } = dayLimits(TODAY);
	TestBed.configureTestingModule({
		imports: [words],
		providers: [provider, { provide: CommissionPicks, useValue: { kindOf: () => null } }],
	});
	TestBed.overrideComponent(CrbGroup, {
		set: {
			imports: [TranslocoTestingModule, FormsModule, DateBox, RangeBox, NgbDropdownModule],
			schemas: [NO_ERRORS_SCHEMA],
		},
	});
	const fixture = TestBed.createComponent(CrbGroup);
	const { shown, at, pick, pickBoth } = page(fixture);
	const condition = { kind: 'condition', field: 'month.saleDate' } as const;
	let group: CommissionConditionGroup = {
		kind: 'group',
		id: 'g',
		join: 'all',
		items: [
			{ ...condition, id: 'one', op: 'is', value: '2025-10-02' },
			{ ...condition, id: 'two', op: 'between', value: null },
		],
	};
	fixture.componentInstance.groupChange.subscribe((next) => {
		group = next;
		fixture.componentRef.setInput('group', next);
	});
	fixture.componentRef.setInput('group', group);
	await shown();
	const values = () => group.items.map((item) => (item.kind === 'condition' ? item.value : null));
	const one = at<HTMLInputElement>('one_day');
	expect([one.type, one.readOnly, one.value]).toEqual(['text', true, 'Thu, 2 Oct 2025']);
	writeInto(one, '2026-01-01');
	await pick('one_day', '2031-10-02');
	expect(rangeSaid(at('two_days')).days).toBe('Start date → End date');
	await pickBoth('two_days', '2027-10-06', '2027-10-10');
	expect(values()).toEqual(['2031-10-02', ['2027-10-06', '2027-10-10']]);
	expect(rangeSaid(at('two_days')).days).toBe('6 Oct – 10 Oct 2027');
	await pickBoth('two_days', '');
	expect(values()).toEqual(['2031-10-02', null]);
	await pick('one_day', '');
	expect(values()[0]).toBeNull();
	expect(asked).toEqual([]);
});

it('tries a sale of today, as the API knows it, or of any day picked', async () => {
	TestBed.configureTestingModule({
		imports: [words],
		providers: [
			dayLimits(TODAY).provider,
			{ provide: CommissionGateway, useValue: { tryIt: () => NEVER } },
			{ provide: ShippingGateway, useValue: { searchProducts: () => of({ items: [] }) } },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
		],
	});
	TestBed.overrideComponent(CrbTry, {
		set: { imports: [TranslocoTestingModule, FormsModule, DateBox], schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(CrbTry);
	fixture.componentRef.setInput('body', CommissionRuleSetBody.parse({ steps: [] }));
	fixture.componentRef.setInput('shops', [{ value: 'loc_1', label: 'Shop' }]);
	const tried = fixture.componentInstance;
	tried.lines.set([{ productId: 'p1', title: 'Saree', quantity: 1 }]);
	expect(tried.request()).toBeNull();
	const { shown, at, pick } = page(fixture);
	await shown();
	expect(at<HTMLInputElement>('scm_try_date').value).toBe('Sat, 26 Dec 2026');
	expect(tried.request()?.saleDate).toBe(TODAY);
	await pick('scm_try_date', '2026-10-20');
	expect(tried.request()?.saleDate).toBe('2026-10-20');
});
