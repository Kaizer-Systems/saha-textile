import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CountPage } from './count-page';

import type { StockCount } from '@saha-textile/contracts';

/** A posted stock count turned round: who may, what it does, and why it was refused. */

/** Only the words this test knows; any other key comes back as it was asked. */
const WORDS: Record<string, string> = { count_problem_stock_moved_meanwhile: 'Stock moved since the count' };

const h = vi.hoisted(() => ({ asked: vi.fn(), closed: false }));
vi.mock('@features/purchasing/shared/popups', () => ({
	askReason: async (_modals: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		h.asked(ask);
		return h.closed ? null : ask.act('Counted the wrong shelf');
	},
}));

const count = (over: object = {}) =>
	({
		id: 'cnt_1',
		number: 'SC/26-27/000004',
		locationId: 'loc_b',
		status: 'posted',
		reversal: null,
		lines: [],
		totals: { skus: 2, counted: 2, differences: 1 },
		...over,
	}) as unknown as StockCount;

async function open(options: { count?: StockCount | null; administrator?: boolean; permissions?: string[] } = {}) {
	const saved = options.count === undefined ? count() : options.count;
	const gateway = {
		count: vi.fn(() => (saved ? of(saved) : throwError(() => new Error('down')))),
		places: vi.fn(() => of([])),
		reverseCount: vi.fn((_id: string, _reason: string) => of(count({ reversal: { reason: 'x' } })) as never),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const reread = vi.spyOn(client, 'invalidateQueries');
	const pill = {
		current: null,
		choices: [{ id: 'loc_b', name: 'Barasat', shortCode: 'BAR' }],
		lookOnly: [{ id: 'loc_g', name: 'Gariahat', shortCode: 'GAR' }],
		elsewhere: [],
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'cnt_1' }) } } },
			{ provide: StockGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { chip: () => of(pill) } },
			{ provide: NgbModal, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: (key: string) => WORDS[key] ?? key } },
			{
				provide: AuthStore,
				useValue: {
					permissions: () => options.permissions ?? ['stock.approve'],
					administrator: () => options.administrator ?? true,
					user: () => ({ id: 'adm_1' }),
				},
			},
		],
	});
	TestBed.overrideComponent(CountPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CountPage);
	for (let i = 0; i < 4; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 0));
	}
	return { c: fixture.componentInstance, gateway, notifier, reread };
}

beforeEach(() => {
	h.closed = false;
	h.asked.mockClear();
});

describe('reversing a posted stock count', () => {
	it('is offered to the super admin who approves write-offs, on a posted count that changed stock', async () => {
		expect((await open()).c.canReverse()).toBe(true);
		const never: Parameters<typeof open>[0][] = [
			{ count: null },
			{ count: count({ status: 'open' }) },
			{ count: count({ reversal: { reason: 'x' } }) },
			{ count: count({ totals: { skus: 2, counted: 2, differences: 0 } }) },
			{ administrator: false },
			{ permissions: [] },
		];
		for (const options of never) expect((await open(options)).c.canReverse()).toBe(false);
	});

	it('turns the differences round with the reason, and reads counts, stock and approvals again', async () => {
		const { c, gateway, notifier, reread } = await open();
		await c.reverse();
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'sa_reverse_title', params: { number: 'SC/26-27/000004' } }),
		);
		expect(gateway.reverseCount).toHaveBeenCalledWith('cnt_1', 'Counted the wrong shelf');
		expect([c.count()?.reversal, c.canReverse()]).toEqual([{ reason: 'x' }, false]);
		expect(reread).toHaveBeenCalledTimes(3);
		expect(notifier.showSuccess).toHaveBeenCalledWith('sa_reversed_done');
	});

	it('changes nothing when the question is closed, or before the count is read', async () => {
		h.closed = true;
		const { c, gateway, notifier } = await open();
		await c.reverse();
		expect([gateway.reverseCount.mock.calls.length, notifier.showSuccess.mock.calls.length]).toEqual([0, 0]);
		const unread = await open({ count: null });
		h.asked.mockClear();
		await unread.c.reverse();
		expect(h.asked).not.toHaveBeenCalled();
	});

	it('says in the count’s own words why the server refused, anything else in the server’s sentence, and never as a code', async () => {
		const { c, gateway } = await open();
		const refused = (code: string, message?: string) =>
			throwError(() => ({ error: { error: { message, issues: [{ code, message }] } } })) as never;
		gateway.reverseCount.mockReturnValueOnce(refused('stock_moved_meanwhile'));
		await expect(c.reverse()).rejects.toEqual({ error: { message: 'Stock moved since the count' } });
		gateway.reverseCount.mockReturnValueOnce(refused('something_else', 'The shelves are being moved.'));
		await expect(c.reverse()).rejects.toEqual({ error: { message: 'The shelves are being moved.' } });
		for (const nothingSaid of [refused('something_else'), throwError(() => new Error('down')) as never]) {
			gateway.reverseCount.mockReturnValueOnce(nothingSaid);
			await expect(c.reverse()).rejects.toEqual({ error: { message: 'purchasing_action_failed' } });
		}
	});
});

describe('where a count is taken, for greying its actions', () => {
	it('is its own location, or every open one for a count of the whole company', async () => {
		expect((await open()).c.countedAt()).toBe('loc_b');
		expect((await open({ count: count({ locationId: null }) })).c.countedAt()).toEqual(['loc_b', 'loc_g']);
	});
});
