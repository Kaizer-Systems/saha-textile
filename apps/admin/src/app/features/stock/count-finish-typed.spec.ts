import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CountPage } from './count-page';

import type { StockCount } from '@saha-textile/contracts';

/** "Done counting" closes a count only after the counts typed on the page were saved. */

const line = {
	variantId: 'v1',
	sku: 'A-1',
	title: 'Silk',
	soldBy: 'piece',
	counted: null,
	note: null,
	difference: null,
};

const count = (counted: number | null, status = 'counting') =>
	({
		id: 'cnt_1',
		number: 'SC/26-27/000004',
		locationId: 'loc_b',
		status,
		lines: [{ ...line, counted }],
		totals: { skus: 1, counted: counted === null ? 0 : 1, differences: 0 },
	}) as unknown as StockCount;

async function open() {
	const gateway = {
		count: () => of(count(null)),
		places: () => of([]),
		enterCounts: vi.fn((_id: string, _body: unknown) => of(count(7))),
		finishCount: vi.fn((_id: string) => of(count(7, 'review'))),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'cnt_1' }) } } },
			{ provide: StockGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: { chip: () => of({ current: null, choices: [], lookOnly: [], elsewhere: [] }) },
			},
			{ provide: NgbModal, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			{
				provide: AuthStore,
				useValue: { permissions: () => [], administrator: () => true, user: () => ({ id: 'adm_1' }) },
			},
		],
	});
	TestBed.overrideComponent(CountPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CountPage);
	const page = fixture.componentInstance;
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(page.count()).not.toBeNull();
	});
	page.type(page.count()!.lines[0]!, 'text', '7');
	return { page, gateway, notifier };
}

describe('Done counting with counts typed and not saved yet', () => {
	it('saves them, then closes the count', async () => {
		const { page, gateway, notifier } = await open();
		await page.finish();
		expect(gateway.enterCounts).toHaveBeenCalledExactlyOnceWith('cnt_1', {
			lines: [{ variantId: 'v1', counted: 7, note: null }],
		});
		expect(gateway.finishCount).toHaveBeenCalledExactlyOnceWith('cnt_1');
		expect(page.count()?.status).toBe('review');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('count_sent_to_review');
	});

	it('leaves the count open, with what was typed, when they were refused or no answer came', async () => {
		const { page, gateway, notifier } = await open();
		gateway.enterCounts.mockReturnValueOnce(throwError(() => new Error('no answer')));
		await page.finish();
		expect(gateway.finishCount).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenCalledTimes(1);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect(page.count()?.status).toBe('counting');
		expect(page.typedOf(page.count()!.lines[0]!).text).toBe('7');
		expect(page.pending()).toHaveLength(1);
		// Pressed again, it goes on from there.
		await page.finish();
		expect(gateway.finishCount).toHaveBeenCalledTimes(1);
	});

	it('says nothing of a review when closing itself was refused, and the counts stay saved', async () => {
		const { page, gateway, notifier } = await open();
		gateway.finishCount.mockReturnValueOnce(throwError(() => new Error('refused')));
		await page.finish();
		expect(notifier.showSuccess.mock.calls).toEqual([['counts_saved']]);
		expect(page.pending()).toEqual([]);
		expect(page.count()?.status).toBe('counting');
	});

	it('does not close the count while they are still being saved', async () => {
		const { page, gateway } = await open();
		const answer = new Subject<StockCount>();
		gateway.enterCounts.mockReturnValueOnce(answer as never);
		const first = page.finish();
		await page.finish();
		expect(gateway.finishCount).not.toHaveBeenCalled();
		answer.next(count(7));
		answer.complete();
		await first;
		expect(gateway.finishCount).toHaveBeenCalledTimes(1);
	});
});
