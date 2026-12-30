import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PickNames } from '@core/picks/pick-names';
import { AuthStore } from '@core/state/auth.store';

import { CommissionPicks, commissionPicksIn } from './commission-picks';

import type { CommissionConditionGroup, CommissionNode, CommissionRuleSetBody } from '@saha-textile/contracts';

/** The products and sale events a commission rule names: picked by name, never by a typed id (picture c2). */

const condition = (field: string | null, value: unknown) => ({ kind: 'condition', id: 'c', field, op: 'is', value });
const group = (...items: unknown[]) =>
	({ kind: 'group', id: 'g', match: 'all', items }) as unknown as CommissionConditionGroup;
const RESULT = { kind: 'result', id: 'r', result: { kind: 'none' } } as unknown as CommissionNode;
const when = (of: CommissionConditionGroup, then: CommissionNode | null = RESULT, otherwise = null as typeof then) =>
	({ kind: 'if', id: 'i', when: of, then, otherwise }) as CommissionNode;
const bands = (...thens: (CommissionNode | null)[]) =>
	({
		kind: 'bands',
		id: 'b',
		field: 'line.net',
		bands: thens.map((then, at) => ({ id: `b${at}`, from: null, to: null, then })),
		otherwise: null,
	}) as unknown as CommissionNode;
const body = (...nodes: (CommissionNode | null)[]) =>
	({
		steps: nodes.map((node, at) => ({ id: `s${at}`, scope: 'eachLine', node })),
	}) as unknown as CommissionRuleSetBody;
const SILK = { id: 'p_1', title: 'Katan silk', sku: 'ST-1' };
const PUJA = { id: 'ev_puja', name: 'Puja sale' };
/** A rule set whose one condition names these. */
const naming = (field: string, ...ids: string[]) => body(when(group(condition(field, ids))));

describe('what a rule set’s blocks name', () => {
	it('is every product and sale event of every condition, each once, however deep', () => {
		const inner = when(group(condition('line.saleEvent', 'ev_puja')), null, RESULT);
		const picked = commissionPicksIn(
			body(
				when(
					group(
						condition('line.product', ['p_1', 'p_2', '', 7]),
						group(condition('line.product', 'p_3'), condition('line.product', 'p_1')),
						condition('line.category', 'cat_silk'),
						condition(null, null),
					),
					bands(inner, null),
				),
				null,
			),
		);
		expect(picked).toEqual({ product: ['p_1', 'p_2', 'p_3'], saleEvent: ['ev_puja'] });
	});
});

describe('picking a product or a sale event', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	function open(permissions: string[] = ['payroll.edit']) {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				CommissionPicks,
				PickNames,
				provideHttpClient(),
				provideHttpClientTesting(),
				{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		});
		const picks = TestBed.inject(CommissionPicks);
		const http = TestBed.inject(HttpTestingController);
		const lists = { '/admin/catalog/products': [SILK], '/admin/events': [PUJA] };
		/** The one read that is waiting on a list; the names a page needs are asked for together, a moment later. */
		const read = async (path: keyof typeof lists) => {
			await Promise.resolve();
			return http.expectOne((r) => r.url.endsWith(path));
		};
		/** Typing has stopped: what each list was asked, and its answer. */
		const typed = () => {
			vi.advanceTimersByTime(250);
			return Object.entries(lists).flatMap(([path, items]) =>
				http
					.match((r) => r.url.endsWith(path))
					.map((asked) => {
						asked.flush({ items });
						return asked.request.params.toString();
					}),
			);
		};
		return { picks, http, read, typed };
	}

	it('lists the first few before anything is typed, then what the search finds once typing stops', () => {
		const { picks, http, typed } = open();
		expect(picks.options('product')).toEqual([]);
		expect(typed()).toEqual(['search=&pageSize=15', 'type=sale&search=&pageSize=15']);
		expect(picks.options('product')).toEqual([{ value: 'p_1', label: 'Katan silk · ST-1' }]);
		expect(picks.options('saleEvent')).toEqual([{ value: 'ev_puja', label: 'Puja sale' }]);
		picks.ask('product', 'ta');
		picks.ask('product', ' tant ');
		expect(typed()).toEqual(['search=tant&pageSize=15']);
		// A search that fails finds nothing, and the next one still asks.
		picks.ask('product', 'silk');
		vi.advanceTimersByTime(250);
		http.expectOne((r) => r.url.endsWith('/admin/catalog/products')).flush('down', {
			status: 500,
			statusText: 'Down',
		});
		expect(picks.options('product')).toEqual([]);
		picks.ask('product', 'kat');
		typed();
		expect(picks.options('product')).toHaveLength(1);
	});

	it('gives no list to a reader who may open neither, and one to whoever may see that list', () => {
		const reader = open(['payroll.index']);
		reader.picks.ask('product', 'silk');
		expect(reader.typed()).toEqual([]);
		expect([reader.picks.options('product'), reader.picks.options('saleEvent')]).toEqual([null, null]);
		reader.picks.follow(naming('line.product', 'p_9'));
		expect(reader.picks.nameOf('p_9')).toBe('scm_pick_name_unread');
		reader.http.verify();
		const products = open(['product.index']).picks;
		expect([products.options('product'), products.options('saleEvent')]).toEqual([[], null]);
	});

	it('knows which condition fields are picked here', () => {
		const { picks } = open();
		expect(['line.product', 'line.saleEvent', 'line.category', null].map((f) => picks.kindOf(f))).toEqual([
			'product',
			'saleEvent',
			null,
			null,
		]);
	});

	it('keeps what the rule set names in the list under its name, read once, and says when one is gone', async () => {
		const { picks, http, read, typed } = open();
		typed();
		const named = naming('line.product', 'p_1', 'p_8', 'p_gone');
		picks.follow(named);
		expect(picks.nameOf('p_8')).toBe('loading');
		const asked = await read('/admin/catalog/products');
		// The search already taught p_1's name.
		expect(asked.request.params.get('ids')).toBe('p_8,p_gone');
		asked.flush({ items: [{ id: 'p_8', title: 'Tant cotton', sku: 'ST-8' }] });
		expect(picks.options('product')).toEqual([
			{ value: 'p_8', label: 'Tant cotton · ST-8' },
			{ value: 'p_gone', label: 'scm_pick_gone_product' },
			{ value: 'p_1', label: 'Katan silk · ST-1' },
		]);
		const before = picks.options('product');
		picks.follow(named);
		expect(picks.options('product')).toBe(before);
		http.verify();
	});

	it('reads a sale event’s name too, and says when it is gone or could not be read', async () => {
		const { picks, read } = open();
		picks.follow(naming('line.saleEvent', 'ev_puja', 'ev_old'));
		(await read('/admin/events')).flush({ items: [{ id: 'ev_puja', name: 'Puja sale' }] });
		expect([picks.nameOf('ev_puja'), picks.nameOf('ev_old')]).toEqual(['Puja sale', 'scm_pick_gone_sale_event']);
		picks.follow(naming('line.saleEvent', 'ev_new'));
		(await read('/admin/events')).flush('down', { status: 500, statusText: 'Down' });
		expect(picks.nameOf('ev_new')).toBe('scm_pick_name_unread');
	});
});
