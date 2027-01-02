import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { currentMonth } from './attendance-page';
import { yearOf } from './employees-page';
import { StatutoryReturnsPage } from './statutory-returns-page';

const h = vi.hoisted(() => ({ undone: true as boolean, ask: vi.fn() }));
vi.mock('@features/accounts/document-undo', async (original) => ({
	...(await original<typeof import('@features/accounts/document-undo')>()),
	askUndo: async (_modals: unknown, _transloco: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		h.ask(ask);
		if (h.undone) await ask.act('paid twice');
		return h.undone;
	},
}));

/** Statutory returns: a challan recorded with its interest or damages, one undone, and what was paid late. */

const ret = (kind: string, over: object = {}) => ({
	kind,
	period: '2026-11',
	periodTo: '2026-11',
	due: '2026-12-15',
	amountPaise: 50_000,
	status: 'ready',
	filedOn: null,
	reference: '',
	stateCode: null,
	...over,
});
const CHART = {
	groups: [
		{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
		{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
	],
	ledgers: [
		{ id: 'l_bank', name: 'Test bank', groupId: 'g_bank', active: true },
		{ id: 'l_cash', name: 'Till', groupId: 'g_cash', active: true },
	],
};

async function open(chart: unknown = CHART) {
	const step = () => vi.fn((..._args: unknown[]) => of({}) as never);
	const gateway = {
		statutory: () => of([ret('pf')]),
		statutoryLate: vi.fn((..._args: unknown[]) => of([]) as never),
		payStatutory: step(),
		undoStatutoryPayment: step(),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popup = { close: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: PayrollGateway, useValue: gateway },
			{
				provide: LedgerGateway,
				useValue: { chart: () => (chart ? of(chart) : throwError(() => new Error('down'))) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open: () => popup } },
			{ provide: AuthStore, useValue: { permissions: () => ['payroll.index', 'payroll.post'] } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => 'en',
					getTranslation: () => ({}),
				},
			},
		],
	});
	TestBed.overrideComponent(StatutoryReturnsPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(StatutoryReturnsPage);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	return { page: fixture.componentInstance, gateway, notifier, popup, settle };
}

beforeEach(() => {
	h.undone = true;
	h.ask.mockClear();
});

describe('recording a challan', () => {
	it('opens on what is still to pay, is paid from a bank and never in cash, and needs a number', async () => {
		const { page, gateway, notifier, popup } = await open();
		expect(page.bankOptions()).toEqual([
			{ value: '', label: '—' },
			{ value: 'l_bank', label: 'Test bank' },
		]);
		expect([page.payingName(), page.left(ret('pf', { paidPaise: 60_000 }) as never)]).toEqual(['', 0]);
		await page.recordPayment();
		page.openPay({} as never, ret('pf', { paidPaise: 20_000 }) as never);
		expect([page.payment().amountINR, page.payReady(), page.payingName()]).toEqual([
			300,
			false,
			`payroll_return_pf · ${page.period(ret('pf') as never)}`,
		]);
		page.patchPayment({ reference: ' TR-1 ' });
		expect(page.payReady()).toBe(false);
		page.patchPayment({ paidFromLedgerId: 'l_bank', amountINR: 0 });
		expect(page.payReady()).toBe(false);
		// Interest or damages alone are a payment too, once its day is there: the box puts it.
		page.patchPayment({ damagesINR: 25 });
		expect([page.payment().paidOn, page.payReady()]).toEqual(['', false]);
		page.patchPayment({ paidOn: '2026-12-10' });
		expect(page.payReady()).toBe(true);
		gateway.payStatutory.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await page.recordPayment();
		expect([notifier.showError.mock.calls[0]?.[0], popup.close.mock.calls.length, page.busy()]).toEqual([
			'payroll_problem_failed',
			0,
			false,
		]);
		await page.recordPayment();
		expect(gateway.payStatutory).toHaveBeenLastCalledWith('pf', '2026-11', {
			paidOn: '2026-12-10',
			reference: ' TR-1 ',
			amountINR: 0,
			paidFromLedgerId: 'l_bank',
			interestINR: 0,
			damagesINR: 25,
			stateCode: null,
		});
		expect([notifier.showSuccess.mock.calls[0]?.[0], popup.close.mock.calls.length]).toEqual([
			'payroll_statutory_paid_saved',
			1,
		]);
	});

	it('names the State of a State’s return, and leaves salary TDS to its own page', async () => {
		const { page, gateway } = await open(null);
		expect(page.bankOptions()).toHaveLength(1);
		page.openPay({} as never, ret('pt', { stateCode: '19' }) as never);
		expect(page.payingName()).toContain(`payroll_return_pt · ${page.stateName('19')} · `);
		page.openPay({} as never, ret('tds') as never);
		await page.recordPayment();
		expect(gateway.payStatutory).not.toHaveBeenCalled();
		expect(page.filingName()).toBe('');
		page.open({} as never, ret('pf') as never);
		expect(page.filingName()).toBe('payroll_return_pf');
	});

	it('is undone with its reason and reference; one never paid, declined, or of TDS is left', async () => {
		const { page, gateway, notifier } = await open();
		await page.undoPayment(ret('pf') as never);
		await page.undoPayment(ret('tds', { paymentReference: 'T-1' }) as never);
		expect(h.ask).not.toHaveBeenCalled();
		await page.undoPayment(ret('pt', { paymentReference: 'T-2', stateCode: '19' }) as never);
		expect(gateway.undoStatutoryPayment).toHaveBeenLastCalledWith('pt', '2026-11', {
			reason: 'paid twice',
			reference: 'T-2',
			stateCode: '19',
		});
		await page.undoPayment(ret('pf', { paymentReference: 'T-3', stateCode: undefined }) as never);
		expect(gateway.undoStatutoryPayment).toHaveBeenLastCalledWith('pf', '2026-11', {
			reason: 'paid twice',
			reference: 'T-3',
			stateCode: null,
		});
		expect(notifier.showSuccess).toHaveBeenCalledTimes(2);
		h.undone = false;
		await page.undoPayment(ret('pf', { paymentReference: 'T-4' }) as never);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(2);
	});
});

describe('what was paid late', () => {
	it('is read for the year picked, and only when its tab is opened', async () => {
		const { page, gateway, settle } = await open();
		expect([gateway.statutoryLate.mock.calls.length, page.shown().length]).toEqual([0, 1]);
		page.tab.set('late');
		await settle();
		expect([gateway.statutoryLate.mock.lastCall, page.shown()]).toEqual([[yearOf(currentMonth())], []]);
	});

	it('says each month on time, not paid yet, or how many days late', async () => {
		const { page } = await open();
		expect(page.month('2026-11')).toBe('November 2026');
		const row = (daysLate: number, paidOn: string | null) => page.lateness({ daysLate, paidOn } as never);
		expect([row(0, '2026-12-10'), row(0, null)]).toEqual([
			'payroll_statutory_on_time',
			'payroll_statutory_not_paid',
		]);
		expect(row(3, '2026-12-18')).toMatch(/^days_late/);
		expect(row(3, null)).toMatch(/^payroll_statutory_not_paid · days_late/);
	});
});
