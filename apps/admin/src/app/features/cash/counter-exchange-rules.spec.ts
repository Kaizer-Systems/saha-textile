import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CounterGateway } from '@core/counter/counter.gateway';
import { refusedDay } from '@core/date-rules/day-limits.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CounterExchangePage } from './counter-exchange';

import type { CounterExchangeWrite } from '@saha-textile/contracts';

/** An exchange at the counter: who sold what goes out, what may come back for which reason, and an exchange pressed twice. */

const line = (lineId: string, over: object = {}) => ({
	lineId,
	sku: lineId.toUpperCase(),
	title: lineId,
	bought: 2,
	returnedBefore: 0,
	returnable: true,
	unit: 'PCS',
	unitPriceINR: 1000,
	invoiced: { quantity: 2, totalINR: 2000 },
	...over,
});
const BILL = {
	orderId: 'ord_c',
	locationId: 'bar',
	salesman: { employeeId: 'emp_1', name: 'Test Seller', code: 'ST007' } as object | null,
	lines: [
		line('tant'),
		line('blouse', { returnable: false, unitPriceINR: 500, invoiced: { quantity: 2, totalINR: 1000 } }),
	],
};
const refusal = (message: string) => throwError(() => ({ error: { message } }));

async function open(options: { bill?: object; exchange?: ((press: number) => unknown) | undefined } = {}) {
	let press = 0;
	const gateway = {
		bill: vi.fn(() => of({ ...BILL, ...options.bill })),
		scan: vi.fn((_code: string) =>
			of({ productId: 'p_1', variationId: null, sku: 'PTC', title: 'Petticoat', soldBy: 'piece' }),
		),
		quote: vi.fn((_write: unknown) => of({ lines: [{ lineTotalINR: 650 }], totalINR: 650 })),
		exchange: vi.fn((_orderId: string, _write: CounterExchangeWrite) => {
			press += 1;
			return (options.exchange?.(press) ?? of({ creditNoteNumber: 'CN/1', sale: null })) as never;
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CounterGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { permissions: () => ['order.return', 'refund.action'] } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => (key === 'pbk_problem_leaf_used' ? 'words' : key) },
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ orderId: 'ord_c' })) } },
		],
	});
	TestBed.overrideComponent(CounterExchangePage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CounterExchangePage);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const page = fixture.componentInstance;
	const row = (lineId: string) => {
		const found = page.rows().find((r) => r.lineId === lineId);
		if (!found) throw new Error(`no line ${lineId}`);
		return found;
	};
	return { page, gateway, settle, row };
}

describe('who sold what goes out', () => {
	it('is the old bill’s salesman until another is picked, whose name goes on the new bill', async () => {
		const { page, gateway, settle, row } = await open();
		expect(page.salesman()).toEqual({ employeeId: 'emp_1', name: 'Test Seller', code: 'ST007', designation: '' });
		const other = { employeeId: 'emp_2', name: 'Second Seller', code: 'ST008', designation: 'Sales' };
		page.pickedSalesman.set(other);
		expect(page.salesman()).toEqual(other);
		page.setBack(row('tant'), 1);
		page.code.set('PTC');
		await page.scan();
		await settle();
		await page.exchange();
		expect(gateway.exchange.mock.calls[0]?.[1]).toMatchObject({ salesmanEmployeeId: 'emp_2' });
	});

	it('must be named before anything goes out, whether cleared here or never on the old bill', async () => {
		for (const bill of [{}, { salesman: null }]) {
			const { page, gateway, settle, row } = await open({ bill });
			if (page.salesman()) page.pickedSalesman.set(null);
			expect(page.salesman()).toBeNull();
			page.setBack(row('tant'), 1);
			// Nothing goes out: nobody sold anything, so nobody is needed.
			expect(page.canExchange()).toBe(true);
			page.code.set('PTC');
			await page.scan();
			await settle();
			expect(page.canExchange()).toBe(false);
			await page.exchange();
			expect(gateway.exchange).not.toHaveBeenCalled();
		}
	});
});

describe('what may come back for which reason', () => {
	it('a piece sold as not returnable comes back for a fault only, and is dropped when the reason changes', async () => {
		const { page, row } = await open();
		expect([row('tant').returnable, row('blouse').returnable, row('blouse').faultOnly]).toEqual([
			true,
			false,
			true,
		]);
		page.setReason('damaged_on_arrival');
		expect(row('blouse').returnable).toBe(true);
		page.setBack(row('tant'), 1);
		page.setBack(row('blouse'), 2);
		page.setGoes(row('tant'), 'damaged');
		expect(page.backINR()).toBe(2000);
		page.setReason('changed_mind');
		expect(page.reason()).toBe('changed_mind');
		expect(page.back()).toEqual({ tant: { quantity: 1, goes: 'damaged' } });
		expect(page.backINR()).toBe(1000);
	});
});

describe('an exchange refused for its day', () => {
	it('says so in the words every page has for a day, and keeps what was chosen', async () => {
		const { page, row } = await open({
			exchange: () => throwError(() => refusedDay('voucher.date', '2026-11-23', 'month_locked')),
		});
		page.setBack(row('tant'), 1);
		await page.exchange();
		expect(page.problem()).toEqual({
			key: 'date_refused_said',
			params: { why: expect.stringMatching(/^date_refused_/) },
		});
		expect(page.back()).toEqual({ tant: { quantity: 1, goes: 'stock' } });
		expect(page.busy()).toBe(false);
	});
});

describe('an exchange pressed again', () => {
	it('keeps its key until it is made, so the same exchange is never made twice', async () => {
		const { page, gateway, row } = await open({
			exchange: (press) => (press === 1 ? refusal('cash_failed') : null),
		});
		page.setBack(row('tant'), 1);
		await page.exchange();
		await page.exchange();
		page.setBack(row('tant'), 1);
		await page.exchange();
		const keys = gateway.exchange.mock.calls.map(([, write]) => write.requestKey);
		expect(keys[0]).toBe(keys[1]);
		// Made: the next one is another exchange.
		expect(keys[2]).not.toBe(keys[1]);
	});

	it('says why it was refused in the words of the page that knows the reason', async () => {
		const used = {
			issues: [{ path: '', code: 'leaf_used', message: 'x', params: { number: 'HB/0041', order: 'ST-9' } }],
		};
		const { page, row } = await open({ exchange: () => throwError(() => ({ error: used })) });
		page.setBack(row('tant'), 1);
		await page.exchange();
		expect(page.problem()).toEqual({
			key: 'pbk_problem_leaf_used',
			params: { number: 'HB/0041', order: 'ST-9' },
		});
	});

	it('starts another, from the bill as it stands now, when told an earlier press went through', async () => {
		const { page, gateway, settle, row } = await open({
			exchange: (press) => (press === 1 ? refusal('counter_exchange_already_made') : null),
		});
		page.setBack(row('tant'), 1);
		gateway.bill.mockReturnValue(of({ ...BILL, lines: [line('tant', { returnedBefore: 1 })] }));
		await page.exchange();
		await settle();
		expect(page.problem()?.key).toBe('counter_problem_counter_exchange_already_made');
		expect(gateway.bill).toHaveBeenCalledTimes(2);
		expect(row('tant').left).toBe(1);
		await page.exchange();
		const keys = gateway.exchange.mock.calls.map(([, write]) => write.requestKey);
		expect(keys).toHaveLength(2);
		expect(keys[1]).not.toBe(keys[0]);
	});
});
