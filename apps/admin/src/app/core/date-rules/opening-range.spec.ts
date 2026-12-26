import { TestBed } from '@angular/core/testing';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { DateRulesGateway } from './date-rules.gateway';
import { dayLimits } from './day-limits.testing';
import { injectOpeningRange, type OpeningRange } from './opening-range';

import type { DateBoundsView } from '@saha-textile/contracts';

/** What a report opens on: worked out from the API's today and limits, never from this computer's clock. */
const open = async (
	limits: Partial<DateBoundsView>,
	offers: (today: string) => OpeningRange | null = (today) => ({ from: '2026-04-01', to: today }),
	provider: object = dayLimits('2026-12-26', limits).provider,
) => {
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provider as never,
		],
	});
	const range = TestBed.runInInjectionContext(() => injectOpeningRange('booksView.asAt', offers));
	const before = [range.from(), range.to()];
	await new Promise((resolve) => setTimeout(resolve, 0));
	TestBed.tick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { range, before, now: () => [range.from(), range.to()] };
};

describe('the days a report opens on', () => {
	it('are the page’s own up to the API’s today, once its limits are read', async () => {
		const { before, now } = await open({});
		expect(before).toEqual(['', '']);
		expect(now()).toEqual(['2026-04-01', '2026-12-26']);
	});

	it('begin where the books do, and end where the days that work do', async () => {
		const first = { on: '2026-06-30', why: 'before_books' } as const;
		expect((await open({ first })).now()).toEqual(['2026-06-30', '2026-12-26']);
		const year = () => ({ from: '2026-04-01', to: '2027-03-31' });
		expect((await open({ first: null }, year)).now()).toEqual(['2026-04-01', '2026-12-26']);
		TestBed.resetTestingModule();
		expect((await open({ last: null }, year)).now()).toEqual(['2026-04-01', '2027-03-31']);
	});

	it('keep a day somebody picked, and stay empty while there is nothing to offer', async () => {
		const { range, now } = await open({}, () => null);
		expect(now()).toEqual(['', '']);
		range.to.set('2026-10-31');
		expect(now()).toEqual(['', '2026-10-31']);
	});

	it('are left to pick when the limits can’t be read', async () => {
		const down = { provide: DateRulesGateway, useValue: { bounds: () => throwError(() => new Error('down')) } };
		expect((await open({}, undefined, down)).now()).toEqual(['', '']);
	});
});
