import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CounterGateway } from '@core/counter/counter.gateway';

import { CounterSoldBy, salesmanLabel } from './counter-sold-by';

import type { CounterCommissionStatus, CounterSalesman } from '@saha-textile/contracts';

/**
 * "Sold by" on a counter sale (Salesman and commission brief, pictures a1, a2 and f2; owner 23 Dec 2026): this shop's own
 * staff, searched as staff type, and what the choice means for commission, never an amount.
 */

const SOHINI: CounterSalesman = { employeeId: 'emp_1', name: 'Sohini Pal', code: 'E015', designation: 'Sales' };
const RAJU: CounterSalesman = { employeeId: 'emp_2', name: 'Raju Das', code: 'E021', designation: null };
const RULES = { id: 'rs_1', name: 'Gariahat rules', version: 3 };
const status = (patch: Partial<CounterCommissionStatus> = {}) =>
	({ businessOn: true, shopOn: true, ruleSet: RULES, ...patch }) as CounterCommissionStatus;
const words = {
	counter_sold_by_required: 'Needed on every bill.',
	counter_sold_by_staff: 'Lists the staff of {{store}}.',
	counter_sold_by_staff_here: 'Lists this shop’s staff.',
	counter_sold_by_rule_set: 'Commission by {{name}}, version {{version}}.',
	counter_sold_by_amount_note: 'The amount shows in their commission.',
	counter_sold_by_off: 'No commission is worked out here.',
	counter_sold_by_no_rule_set: 'No rule set is in force today.',
};

async function setup(inputs: Record<string, unknown> = {}, commission = status()) {
	const gateway = {
		salesmen: vi.fn((_locationId: string, q: string) => of(q === 'raju' ? [RAJU] : [SOHINI, RAJU])),
		commission: vi.fn((_locationId: string) => of(commission)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CounterSoldBy,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [provideTanStackQuery(new QueryClient()), { provide: CounterGateway, useValue: gateway }],
	});
	const fixture = TestBed.createComponent(CounterSoldBy);
	const set = async (patch: Record<string, unknown>) => {
		for (const [name, value] of Object.entries(patch)) fixture.componentRef.setInput(name, value);
		await read();
	};
	const read = async () => {
		for (let i = 0; i < 4; i++) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done));
		}
		fixture.detectChanges();
	};
	await set({ locationId: 'loc_gar', storeName: 'Gariahat store', ...inputs });
	const help = () =>
		(fixture.nativeElement as HTMLElement)
			.querySelector('#counter_sold_by_help')
			?.textContent?.replace(/\s+/g, ' ')
			.trim();
	return { c: fixture.componentInstance, gateway, set, read, help };
}
const labels = (c: CounterSoldBy) => c.options().map((row) => (row as { label: string }).label);

afterEach(() => vi.useRealTimers());

describe('Sold by', () => {
	it('names a salesman by name, code and what they do, leaving out what they lack', () => {
		expect([salesmanLabel(SOHINI), salesmanLabel(RAJU)]).toEqual(['Sohini Pal · E015 · Sales', 'Raju Das · E021']);
	});

	it('lists the shop’s own staff, and nobody before the counter has a shop', async () => {
		const { c, gateway, set } = await setup({ locationId: null });
		expect([gateway.salesmen.mock.calls.length, gateway.commission.mock.calls.length, c.options()]).toEqual([
			0,
			0,
			[],
		]);
		await set({ locationId: 'loc_gar' });
		expect(gateway.salesmen).toHaveBeenCalledWith('loc_gar', '');
		expect(labels(c)).toEqual(['Sohini Pal · E015 · Sales', 'Raju Das · E021']);
	});

	it('searches on the server once staff stop typing, and keeps the person chosen in the list', async () => {
		const { c, gateway, read } = await setup();
		c.pick({ value: 'emp_1' } as never);
		expect(c.salesman()).toEqual(SOHINI);
		vi.useFakeTimers();
		c.search({ search: 'ra' } as never);
		vi.advanceTimersByTime(200);
		c.search({ search: ' raju ' } as never);
		vi.advanceTimersByTime(300);
		vi.useRealTimers();
		await read();
		expect(gateway.salesmen.mock.calls.map(([, q]) => q)).toEqual(['', 'raju']);
		expect(labels(c)).toEqual(['Sohini Pal · E015 · Sales', 'Raju Das · E021']);
	});

	it('takes one person at a time, ignores the same one picked again, and clears', async () => {
		const { c } = await setup();
		const chosen = vi.fn();
		c.salesman.subscribe(chosen);
		c.pick({ value: undefined } as never);
		c.pick({ value: 'emp_2' } as never);
		c.pick({ value: 'emp_2' } as never);
		c.pick({ value: null } as never);
		c.pick({ value: 'emp_gone' } as never);
		expect(chosen.mock.calls).toEqual([[RAJU], [null]]);
	});

	it('picks nobody while the list is still on its way', async () => {
		const { c } = await setup({ locationId: null });
		c.pick({ value: 'emp_1' } as never);
		expect(c.salesman()).toBeNull();
	});
});

describe('What the choice means for commission', () => {
	it('names the shop’s staff and the rule set in force, then that the amount is shown elsewhere', async () => {
		const { c, set, help } = await setup();
		expect(c.off()).toBeNull();
		expect(help()).toBe(
			'Needed on every bill. Lists the staff of Gariahat store. Commission by Gariahat rules, version 3.',
		);
		await set({ storeName: '' });
		expect(help()).toContain('Lists this shop’s staff.');
		await set({ salesman: SOHINI });
		expect(help()).toBe('Commission by Gariahat rules, version 3. The amount shows in their commission.');
	});

	it('says no commission is worked out while a switch is off or no rule set is in force', async () => {
		for (const [patch, off, said] of [
			[{ businessOn: false }, 'off', 'Needed on every bill. No commission is worked out here.'],
			[{ shopOn: false }, 'off', 'Needed on every bill. No commission is worked out here.'],
			[{ ruleSet: null }, 'noRuleSet', 'Needed on every bill. No rule set is in force today.'],
		] as const) {
			const { c, help } = await setup({}, status(patch));
			expect([c.off(), c.ruleSet(), help()]).toEqual([off, null, said]);
		}
	});

	it('leaves the help line out where the screen says its own, and asks nothing about commission', async () => {
		const { gateway, help } = await setup({ help: false });
		expect([gateway.commission.mock.calls.length, help()]).toEqual([0, undefined]);
	});
});
