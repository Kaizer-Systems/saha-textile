import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommissionGateway } from '@core/commission/commission.gateway';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';

import { CrbTry } from './crb-try';

import type { CommissionRuleSetBody, CommissionTestSale, CommissionTryLine } from '@saha-textile/contracts';

/** Try it (picture c1): a sale of real products worked out on the blocks as they stand, and kept as a test sale. */

const BODY = { steps: [], adjust: [] } as unknown as CommissionRuleSetBody;
const SHOPS = [
	{ value: 'loc_1', label: 'Test shop' },
	{ value: 'loc_2', label: 'Second shop' },
];
const row = (id: string) => ({ id, title: `Saree ${id}`, sku: `SKU-${id}` });
const worked = (over: object = {}) => ({ status: 'worked', totalINR: 250, lines: [], ...over });
const refused = { error: { error: { message: 'commission_try_line_unpriced' } } };

/** The page with the day its box puts in (today in India); `day` empty is before the box has. */
function setup(inputs: Record<string, unknown> = {}, permissions = ['cash.count'], day = '2026-11-21') {
	const gateway = { tryIt: vi.fn(() => of(worked()) as never) };
	const products = { searchProducts: vi.fn(() => of({ items: [row('p1'), row('p2')] }) as never) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: CommissionGateway, useValue: gateway },
			{ provide: ShippingGateway, useValue: products },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, string>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => 'en',
				},
			},
		],
	});
	TestBed.overrideComponent(CrbTry, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CrbTry);
	for (const [name, value] of Object.entries({ body: BODY, shops: SHOPS, ...inputs }))
		fixture.componentRef.setInput(name, value);
	const c = fixture.componentInstance;
	c.saleDate.set(day);
	const wait = (ms: number) => {
		fixture.detectChanges();
		vi.advanceTimersByTime(ms);
		fixture.detectChanges();
	};
	wait(300);
	return { c, fixture, gateway, products, wait };
}

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-11-20T20:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('the sale that is tried', () => {
	it('starts at the first shop with the first products listed, and its day is the box’s to put in', () => {
		const { c, products } = setup({}, [], '');
		expect([c.locationId(), c.saleDate()]).toEqual(['loc_1', '']);
		expect(products.searchProducts).toHaveBeenCalledWith('');
		expect(c.productOptions()).toEqual([
			{ value: 'p1', label: 'Saree p1 · SKU-p1' },
			{ value: 'p2', label: 'Saree p2 · SKU-p2' },
		]);
		expect(c.request()).toBeNull();
		// A product picked and still no day: nothing is asked.
		c.pick('p1');
		expect(c.request()).toBeNull();
		c.saleDate.set('2026-11-21');
		expect(c.request()?.saleDate).toBe('2026-11-21');
		expect(setup({ shops: [] }).c.locationId()).toBe('');
	});

	it('takes a product by its name, one more of it when picked again, up to 99, and lets it go', () => {
		const { c, products, wait } = setup();
		c.search('  silk ');
		wait(300);
		expect(products.searchProducts).toHaveBeenLastCalledWith('silk');
		c.pick('unknown');
		c.pick('p1');
		c.pick('p2');
		c.pick('p1');
		expect(c.lines().map((line) => [line.productId, line.quantity])).toEqual([
			['p1', 2],
			['p2', 1],
		]);
		c.setQuantity(0, '500');
		c.pick('p1');
		c.setQuantity(1, 'x');
		expect(c.lines().map((line) => line.quantity)).toEqual([99, 1]);
		c.removeLine(0);
		expect(c.lines().map((line) => line.productId)).toEqual(['p2']);
	});

	it('shows no product when the search can’t be read', () => {
		const { c, products, wait } = setup();
		products.searchProducts.mockReturnValue(throwError(() => new Error('down')) as never);
		c.search('silk');
		wait(300);
		expect(c.productOptions()).toEqual([]);
	});

	it('is worked out a moment after it changes, with the salesman, who is picked again at another shop', () => {
		const { c, gateway, wait } = setup();
		c.pick('p1');
		c.salesman.set({ employeeId: 'emp_1' } as never);
		wait(500);
		expect(gateway.tryIt).toHaveBeenLastCalledWith({
			body: BODY,
			locationId: 'loc_1',
			saleDate: '2026-11-21',
			employeeId: 'emp_1',
			lines: [{ productId: 'p1', variationId: null, quantity: 1 }],
			paidBy: ['cash'],
			buyerHasGstin: false,
		});
		expect(c.outcome()?.totalINR).toBe(250);
		c.setShop('loc_1');
		expect(c.salesman()).not.toBeNull();
		c.setShop('loc_2');
		expect([c.locationId(), c.salesman()]).toEqual(['loc_2', null]);
		expect([c.canPickSalesman(), setup({}, []).c.canPickSalesman()]).toEqual([true, false]);
	});

	it('says why it can’t be worked out, and asks nothing while the blocks have mistakes', () => {
		const { c, gateway, wait, fixture } = setup();
		gateway.tryIt.mockReturnValueOnce(throwError(() => refused) as never);
		c.pick('p1');
		wait(500);
		expect([c.outcome(), c.problem()]).toEqual([null, 'scm_err_commission_try_line_unpriced']);
		gateway.tryIt.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		c.pick('p1');
		wait(500);
		expect(c.problem()).toBe('ship_err_general');
		c.pick('p1');
		wait(500);
		expect([c.outcome()?.totalINR, c.problem()]).toEqual([250, null]);
		const asked = gateway.tryIt.mock.calls.length;
		fixture.componentRef.setInput('blocked', true);
		wait(500);
		expect(c.outcome()).toBeNull();
		fixture.componentRef.setInput('blocked', false);
		fixture.componentRef.setInput('pending', true);
		wait(500);
		expect(gateway.tryIt.mock.calls.length).toBe(asked);
	});
});

const view = (over: Partial<CommissionTryLine> = {}) =>
	({
		taxableINR: 59_047.62,
		leftOut: null,
		trace: [],
		payDate: null,
		payrollMonth: null,
		...over,
	}) as CommissionTryLine;
const trace = (over: object) =>
	({ band: null, otherwise: false, result: 'percent', percent: null, unitAmountINR: null, ...over }) as never;

describe('what a tried line says', () => {
	it('is the answer’s own line, and none while the lines have changed since', () => {
		const { c } = setup();
		c.pick('p1');
		expect(c.view(0)).toBeNull();
		c.outcome.set(worked({ lines: [view()] }) as never);
		expect(c.view(0)).toEqual(view());
		expect(c.view(3)).toBeNull();
		c.pick('p2');
		expect(c.view(0)).toBeNull();
	});

	it('is its taxable value, the band or the otherwise, and what that gives', () => {
		const { c } = setup();
		const said = (over: Partial<CommissionTryLine>) => c.subline(view(over)).split(' · ').slice(1);
		expect(c.subline(view())).toBe('scm_try_taxable(₹59,047.62)');
		expect(said({ trace: [trace({ band: 3, percent: 2.5 })] })).toEqual(['scm_rule_band(3)', '2.5%']);
		expect(said({ trace: [trace({ otherwise: true, result: 'amount', unitAmountINR: 50 })] })).toEqual([
			'scm_rule_otherwise',
			'₹50',
		]);
		expect(said({ trace: [trace({ result: 'nothing' }), trace({ result: 'none' })] })).toEqual([
			'scm_w_nothing',
			'ship_slot_empty',
		]);
		expect(said({ trace: [trace({}), trace({ result: 'amount' })] })).toEqual([]);
		expect(said({ leftOut: 'saleEvent' })).toEqual(['scm_try_left_out_saleEvent']);
	});

	it('names the day it is paid and the payroll it reaches, once both are known', () => {
		const { c } = setup();
		expect(c.paidWords(view({ payDate: '2026-07-31', payrollMonth: '2026-07' }))).toContain('July 2026');
		expect(c.paidWords(view({ payDate: '2026-07-31' }))).toBe('');
		expect(c.paidWords(view())).toBe('');
	});
});

describe('keeping it as a test sale', () => {
	it('needs a sale that was worked out and a name, then holds the amount it must still give', () => {
		const { c, wait } = setup();
		const kept: CommissionTestSale[] = [];
		c.saveTestSale.subscribe((sale) => kept.push(sale));
		c.saleName.set('Two sarees');
		c.keep();
		c.pick('p1');
		c.keep();
		wait(500);
		c.saleName.set('  ');
		c.keep();
		expect(kept).toEqual([]);
		c.naming.set(true);
		c.saleName.set(' Two sarees ');
		c.keep();
		expect(kept).toEqual([
			{
				id: expect.stringMatching(/^test-/),
				name: 'Two sarees',
				locationId: 'loc_1',
				saleDate: '2026-11-21',
				employeeId: null,
				lines: [{ productId: 'p1', variationId: null, quantity: 1 }],
				expectedINR: 250,
			},
		]);
		expect([c.naming(), c.saleName()]).toEqual([false, '']);
	});
});
