import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommissionGateway } from '@core/commission/commission.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CommissionPage, commissionMoney, cutToNothing } from './commission-page';

import type { CommissionStatementRow } from '@saha-textile/contracts';

const h = vi.hoisted(() => ({ saved: vi.fn() }));
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: h.saved,
}));

/** Payroll › Sales commission: the month (picture d1), a person's statement (d2) and My commission (S12). */

const rowOf = (over: object = {}) =>
	({
		kind: 'earned',
		standing: 'due',
		orderNumber: 'ST-2607-000001',
		invoiceNumber: 'TI/1',
		itemTitle: 'Test saree',
		saleDate: '2026-07-04',
		payDate: '2026-10-02',
		amountINR: 1_914.29,
		earnedINR: 1_914.29,
		cuts: [],
		takesBack: null,
		ruleSetVersion: null,
		ruleSetName: null,
		trace: null,
		...over,
	}) as unknown as CommissionStatementRow;
const STATEMENT = {
	rows: [rowOf(), rowOf({ standing: 'onHold' }), rowOf({ standing: 'paid' })],
	counts: { all: 3, onHold: 1, due: 1, paid: 1, takenBack: 0 },
};

interface Options {
	mine?: boolean;
	employeeId?: string;
	month?: string | null;
	permissions?: string[];
	statement?: unknown;
	lang?: string;
}
async function open(options: Options = {}) {
	const answer = () => (options.statement ? throwError(() => options.statement) : of(STATEMENT)) as never;
	const file = () => of(new Blob(['x']));
	const gateway = {
		month: vi.fn((_month: string) => of({ rows: [] })),
		statement: vi.fn((_id: string, _month: string) => answer()),
		mine: vi.fn((_month: string) => answer()),
		statementsPdf: vi.fn((_month: string) => file()),
		statementPdf: vi.fn((_id: string | null, _month: string) => file()),
	};
	const router = { navigate: vi.fn() };
	const notifier = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CommissionGateway, useValue: gateway },
			{ provide: Router, useValue: router },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: () => options.permissions ?? ['payroll.index', 'order.index'] },
			},
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, string>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => options.lang ?? 'en',
				},
			},
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: { data: options.mine ? { mine: true } : {} },
					paramMap: of(convertToParamMap(options.employeeId ? { employeeId: options.employeeId } : {})),
					queryParamMap: of(
						convertToParamMap(options.month === null ? {} : { month: options.month ?? '2026-10' }),
					),
				},
			},
		],
	});
	TestBed.overrideComponent(CommissionPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CommissionPage);
	for (let i = 0; i < 5; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 5));
	}
	return { c: fixture.componentInstance, gateway, router, notifier };
}

beforeEach(() => h.saved.mockClear());

describe('the money', () => {
	it('is in rupees to the paisa, with a minus for what is taken back', () => {
		expect([commissionMoney(1_914.29), commissionMoney(-20)]).toEqual(['₹1,914.29', '−₹20.00']);
	});

	it('know a line a return cut to nothing from one that earned nothing', () => {
		expect(cutToNothing({ kind: 'earned', amountINR: 0, earnedINR: 5 } as never)).toBe(true);
		expect(cutToNothing({ kind: 'earned', amountINR: 0, earnedINR: 0 } as never)).toBe(false);
		expect(cutToNothing({ kind: 'earned', amountINR: 3, earnedINR: 5 } as never)).toBe(false);
		expect(cutToNothing({ kind: 'takeBack', amountINR: 0, earnedINR: 5 } as never)).toBe(false);
	});
});

describe('Sales commission', () => {
	it('of everyone reads the month in the address, or this month when it is not one', async () => {
		const { c, gateway } = await open();
		expect([c.month(), c.canSeeAll(), c.canOpenOrders()]).toEqual(['2026-10', true, true]);
		expect(gateway.month).toHaveBeenCalledWith('2026-10');
		expect([gateway.statement, gateway.mine].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
		expect([c.rows(), c.count('all')]).toEqual([[], 0]);
		const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);
		expect([(await open({ month: null })).c.month(), (await open({ month: 'soon' })).c.month()]).toEqual([
			today,
			today,
		]);
	});

	it('offers a year back and two months ahead, and an older month that was opened', async () => {
		const { c } = await open({ month: '2020-01' });
		expect(c.monthOptions()[0]).toEqual({ value: '2020-01', label: 'January 2020' });
		expect(c.monthOptions()).toHaveLength((await open({ month: null })).c.monthOptions().length + 1);
	});

	it('of one person shows their lines by how each stands, with the count of each', async () => {
		const { c, gateway } = await open({ employeeId: 'emp_1' });
		expect(gateway.statement).toHaveBeenCalledWith('emp_1', '2026-10');
		expect(gateway.month).not.toHaveBeenCalled();
		expect([c.rows().length, c.problemKey()]).toEqual([3, null]);
		c.filter.set('onHold');
		expect(c.rows().map((row) => row.standing)).toEqual(['onHold']);
		expect(c.filters.map((filter) => c.filterWords(filter))).toEqual([
			'scm_filter_all (3)',
			'scm_standing_onHold (1)',
			'scm_due_in(October) (1)',
			'scm_standing_paid (1)',
			'scm_standing_takenBack (0)',
		]);
		expect(['onHold', 'due', 'paid', 'takenBack'].map((standing) => c.pill(standing as never))).toEqual([
			'status-pending',
			'status-success',
			'status-success',
			'status-awaiting_for_approval',
		]);
	});

	it('of one’s own reads only that, whatever else they may see', async () => {
		const { c, gateway } = await open({ mine: true });
		expect(gateway.mine).toHaveBeenCalledWith('2026-10');
		expect([gateway.month, gateway.statement].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
		expect(c.canSeeAll()).toBe(false);
		expect((await open({ permissions: [] })).c.canSeeAll()).toBe(false);
	});

	it('says why a statement can’t be shown', async () => {
		const known = await open({
			mine: true,
			statement: { error: { error: { message: 'attendance_no_employee' } } },
		});
		expect(known.c.problemKey()).toBe('payroll_problem_attendance_no_employee');
		expect((await open({ mine: true, statement: new Error('down') })).c.problemKey()).toBe(
			'something_went_wrong_please_try_again',
		);
	});

	it('changes the month in the address, and does nothing for none or the same one', async () => {
		const { c, router } = await open();
		c.setMonth('');
		c.setMonth('2026-10');
		expect(router.navigate).not.toHaveBeenCalled();
		c.setMonth('2026-09');
		expect(router.navigate).toHaveBeenCalledWith(
			[],
			expect.objectContaining({ queryParams: { month: '2026-09' }, queryParamsHandling: 'merge' }),
		);
		expect(c.monthEndDay()).toContain('Oct 2026');
	});
});

describe('a line of the statement', () => {
	it('names its day, bill and item: a return’s own day and credit note on a minus line', async () => {
		const { c } = await open();
		const earned = rowOf();
		expect([c.saleDay(earned), c.bill(earned), c.item(earned)]).toEqual([
			c.day('2026-07-04'),
			'TI/1',
			'Test saree',
		]);
		expect(c.bill(rowOf({ invoiceNumber: null }))).toBe('ST-2607-000001');
		const back = (takesBack: object | null, over: object = {}) => rowOf({ kind: 'takeBack', takesBack, ...over });
		const returned = back({ creditNoteNumber: 'CN/1', reason: 'return', paidMonth: '2026-09' });
		expect([c.saleDay(returned), c.bill(returned), c.item(returned), c.rule(returned)]).toEqual([
			c.day('2026-10-02'),
			'CN/1',
			'scm_item_return_of(TI/1)',
			'scm_rule_paid_in(September)',
		]);
		const moved = back({ creditNoteNumber: null, reason: 'salesmanChanged', paidMonth: null });
		expect([c.bill(moved), c.item(moved), c.rule(moved)]).toEqual([
			'TI/1',
			'scm_item_salesman_changed_of(TI/1)',
			'—',
		]);
		expect([c.bill(back(null, { invoiceNumber: null })), c.item(back(null, { invoiceNumber: null }))]).toEqual([
			'ST-2607-000001',
			'scm_item_return_of(ST-2607-000001)',
		]);
	});

	it('says a return or a change of salesman cut it, the last one', async () => {
		const { c } = await open();
		const cut = (reason: string) =>
			c.item(
				rowOf({
					cuts: [
						{ reason: 'x', at: '2026-08-01' },
						{ reason, at: '2026-08-09' },
					],
				}),
			);
		expect(cut('return')).toBe(`scm_item_returned(Test saree|${c.day('2026-08-09')})`);
		expect(cut('salesmanChanged')).toBe(`scm_item_salesman_changed(Test saree|${c.day('2026-08-09')})`);
	});

	it('writes its rule: the version, the band or the otherwise, what it gave and the wait', async () => {
		const { c } = await open();
		const trace = (over: object) => ({ band: null, otherwise: false, result: 'percent', percent: null, ...over });
		const rule = (over: object) => c.rule(rowOf(over));
		expect(rule({ ruleSetVersion: 1, trace: trace({ band: 3, percent: 2.5, delayDays: 90 }) })).toBe(
			'V1 · scm_rule_band(3) · 2.5% · scm_rule_days(90)',
		);
		expect(rule({ trace: trace({ otherwise: true, result: 'amount', unitAmountINR: 50 }) })).toBe(
			'scm_rule_otherwise · ₹50.00',
		);
		expect(rule({ trace: trace({ result: 'amount', unitAmountINR: null }) })).toBe('—');
		expect(rule({ trace: trace({}), ruleSetName: 'Counter' })).toBe('Counter');
		expect(rule({})).toBe('—');
	});

	it('says when it is due, else how it stands', async () => {
		const { c } = await open();
		expect([c.statusWords(rowOf()), c.statusWords(rowOf({ standing: 'paid' }))]).toEqual([
			'scm_due_in(October)',
			'scm_standing_paid',
		]);
	});
});

describe('printing', () => {
	it('makes everyone’s statement of the month, one person’s, or one’s own', async () => {
		const all = await open();
		await all.c.print();
		expect(all.gateway.statementsPdf).toHaveBeenCalledWith('2026-10');
		expect(h.saved).toHaveBeenLastCalledWith('commission-statements-2026-10.pdf', expect.any(Blob));
		const one = await open({ employeeId: 'emp_1' });
		await one.c.print();
		expect(one.gateway.statementPdf).toHaveBeenCalledWith('emp_1', '2026-10');
		expect(h.saved).toHaveBeenLastCalledWith('commission-statement-2026-10.pdf', expect.any(Blob));
		const own = await open({ mine: true });
		await own.c.print();
		expect(own.gateway.statementPdf).toHaveBeenCalledWith(null, '2026-10');
	});

	it('makes one file at a time, and says when it could not', async () => {
		const { c, gateway, notifier } = await open();
		c.printing.set(true);
		await c.print();
		expect(gateway.statementsPdf).not.toHaveBeenCalled();
		c.printing.set(false);
		gateway.statementsPdf.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.print();
		expect(notifier.showError).toHaveBeenCalledWith('payroll_problem_failed');
		// Nobody in reach has earned a commission: said in words, not as a failed file.
		const issues = [{ code: 'commission_statement_none', message: 'commission_statement_none' }];
		gateway.statementsPdf.mockReturnValueOnce(throwError(() => ({ error: { error: { issues } } })) as never);
		await c.print();
		expect(notifier.showError).toHaveBeenLastCalledWith('scm_err_commission_statement_none');
		expect([h.saved.mock.calls.length, c.printing()]).toEqual([0, false]);
	});
});
