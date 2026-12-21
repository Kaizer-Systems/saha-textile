import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ProductScreen, injectPlanFeatures } from './product-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';

import type { ProductAction, ProductRow } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	q: { data: () => unknown; isPlaceholderData: () => boolean };
	data: () => unknown;
	refreshing: () => boolean;
	modal: () => ProductAction | null;
	modalForm: () => unknown;
	screens: { data: () => unknown };
	open(r: ProductRow): void;
	act(a: ProductAction): void;
	followUp(): void;
	vendorName: () => string;
	viewButtons: () => Array<{ t: string; primary?: boolean; tone?: string; run: () => void }>;
}

const view = (name: string) => ({
	state: 'ok',
	data: { type: 'view', view: { head: { name }, actions: [], links: [] } },
});
const action = (form: string): ProductAction => ({ label: form, form, tone: 'ghost' });
const row: ProductRow = { id: 'd1', name: 'web-1', cells: {}, tone: null };

function make(options: {
	screen?: string;
	tab: string;
	tabAnswer?: () => Promise<unknown>;
	states?: Record<string, string>;
	vendor?: string;
}) {
	const params = new BehaviorSubject(convertToParamMap({}));
	const api = {
		productScreens: vi.fn(async () => ({
			droplets: {
				tabs: ['list', 'detail', 'create', 'creating', 'snapshot'],
				forms: ['create'],
				vendor: 'digitalocean',
			},
			plain: { tabs: ['list'], forms: [], vendor: 'cloudflare' },
			cron: { tabs: ['list', 'detail'], forms: [], vendor: 'shop', byEnvironment: true, refreshMs: 200 },
		})),
		productTab: vi.fn(options.tabAnswer ?? (async () => view('first'))),
		productForm: vi.fn(async (_p: string, _r: string, _s: string, form: string) =>
			form === 'resize'
				? { state: 'ok', data: { type: 'form', form: { key: 'resize' } } }
				: { state: 'ok', data: { type: 'view', view: { actions: [], links: [] } } },
		),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { queryParamMap: params } },
			PageAction,
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'proj_1',
					repoId: () => 'shop',
					repoMenu: () => ({ screens: { plain: { states: options.states ?? {} } } }),
				},
			},
		],
	});
	TestBed.overrideComponent(ProductScreen, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ProductScreen);
	fixture.componentRef.setInput('screen', options.screen ?? 'droplets');
	fixture.componentRef.setInput('tab', options.tab);
	if (options.vendor) fixture.componentRef.setInput('vendor', options.vendor);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Screen, api, router, params, fixture };
}

describe('a product screen', () => {
	it('keeps the last answer on screen while another product of the same tab is read', async () => {
		let answer = view('first');
		let release: () => void = () => undefined;
		const { c, params, fixture } = make({
			tab: 'detail',
			tabAnswer: () =>
				answer.data.view.head.name === 'first'
					? Promise.resolve(answer)
					: new Promise((resolve) => {
							release = () => resolve(answer);
						}),
		});
		await vi.waitFor(() => expect(c.data()).toEqual(view('first').data));
		answer = view('second');
		params.next(convertToParamMap({ id: 'd2' }));
		fixture.detectChanges();
		await vi.waitFor(() => expect(c.q.isPlaceholderData()).toBe(true));
		expect(c.refreshing()).toBe(true);
		expect(c.data()).toEqual(view('first').data);
		release();
		await vi.waitFor(() => expect(c.data()).toEqual(view('second').data));
	});

	it('reads a Monitor tab again for each time range, and keeps one read for other tabs', async () => {
		const { c, api, params, fixture } = make({ tab: 'monitor' });
		await vi.waitFor(() => expect(c.data()).toEqual(view('first').data));
		expect(api.productTab).toHaveBeenLastCalledWith('proj_1', 'shop', 'droplets', 'monitor', null, '24h', null);
		params.next(convertToParamMap({ range: '7d' }));
		fixture.detectChanges();
		await vi.waitFor(() =>
			expect(api.productTab).toHaveBeenLastCalledWith('proj_1', 'shop', 'droplets', 'monitor', null, '7d', null),
		);
	});

	it('reads a screen about one environment for the switch’s, afresh for another one, and again every so often', async () => {
		let release: () => void = () => undefined;
		const answers = { production: Promise.resolve(view('production')) } as Record<string, Promise<unknown>>;
		answers['staging'] = new Promise((resolve) => (release = () => resolve(view('staging'))));
		const state = () => TestBed.inject(ConsoleState);
		const { c, api, fixture } = make({
			screen: 'cron',
			tab: 'list',
			vendor: 'shop',
			tabAnswer: () => answers[state().environment()] ?? Promise.resolve(view('other')),
		});
		state().setEnvironment('production');
		fixture.detectChanges();
		await vi.waitFor(() => expect(c.data()).toEqual(view('production').data));
		expect(api.productTab).toHaveBeenLastCalledWith('proj_1', 'shop', 'cron', 'list', null, '24h', 'production');
		expect(c.vendorName()).toBe('the shop');
		state().setEnvironment('staging');
		fixture.detectChanges();
		// Production's jobs are never shown under Staging's name while its own are read.
		await vi.waitFor(() => expect(c.data()).toBeNull());
		release();
		await vi.waitFor(() => expect(c.data()).toEqual(view('staging').data));
		const reads = api.productTab.mock.calls.length;
		await vi.waitFor(() => expect(api.productTab.mock.calls.length).toBeGreaterThan(reads));
	});

	it('shows nothing for an answer that is not ok', async () => {
		const { c } = make({ tab: 'list', tabAnswer: async () => ({ state: 'error', message: 'No key' }) });
		await vi.waitFor(() => expect(c.q.data()).toBeTruthy());
		expect(c.data()).toBeNull();
	});

	it('opens a row on its Use tab, a button on its own tab or as a form, and follows a create', async () => {
		const { c, router } = make({ tab: 'create' });
		await vi.waitFor(() => expect(c.screens.data()).toBeTruthy());
		c.open(row);
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'detail', id: 'd1' },
			queryParamsHandling: 'merge',
		});
		c.act(action('snapshot'));
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'snapshot' },
			queryParamsHandling: 'merge',
		});
		c.act(action('create'));
		expect(c.modal()?.form).toBe('create');
		await vi.waitFor(() => expect(c.modalForm()).toBeNull());
		c.act(action('resize'));
		await vi.waitFor(() => expect(c.modalForm()).toEqual({ key: 'resize' }));
		c.followUp();
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'creating' },
			queryParamsHandling: 'merge',
		});
	});

	it('leaves a screen without a Use tab or a Creating tab where it is', async () => {
		const plain = make({ screen: 'plain', tab: 'list' });
		await vi.waitFor(() => expect(plain.c.screens.data()).toBeTruthy());
		plain.c.open(row);
		plain.c.followUp();
		expect(plain.router.navigate).not.toHaveBeenCalled();
		const menuOnly = make({ screen: 'plain', tab: 'take', states: { restoring: 'Restoring' } });
		await vi.waitFor(() => expect(menuOnly.c.screens.data()).toBeTruthy());
		menuOnly.c.followUp();
		expect(menuOnly.router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'restoring' },
			queryParamsHandling: 'merge',
		});
	});
});

describe('a product screen in the kit', () => {
	it('names its provider, asks which item a tab is about, and moves the choice and the range in the address', async () => {
		const names = ['cloudflare', 'github', 'digitalocean', 'local'].map((vendor) =>
			make({ tab: 'list', vendor }).c.vendorName(),
		);
		expect(names).toEqual(['Cloudflare', 'GitHub', 'DigitalOcean', 'this Mac’s stack']);
		const { c, router } = make({
			tab: 'detail',
			tabAnswer: async () => ({
				state: 'ok',
				data: {
					type: 'view',
					view: { head: null, actions: [], links: [] },
					picker: { label: 'Droplet', value: null, options: [{ value: 'd1', label: 'web-1' }] },
				},
			}),
		});
		const page = TestBed.inject(PageAction);
		await vi.waitFor(() => expect(page.pick()?.label).toBe('Droplet'));
		expect(page.pick()?.options).toEqual([{ value: 'd1', label: 'web-1' }]);
		page.pick()?.set('d1');
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { id: 'd1' },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
		(c as unknown as { setRange(r: string): void }).setRange('7d');
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { range: '7d' },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
		const none = make({ tab: 'list' });
		await vi.waitFor(() => expect(none.c.data()).toBeTruthy());
		expect(TestBed.inject(PageAction).pick()).toBeNull();
	});

	it('puts the actions that are not tabs, and the links, in the first card, and the main one by the title', async () => {
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { c, router } = make({
			tab: 'list',
			tabAnswer: async () => ({
				state: 'ok',
				data: {
					type: 'view',
					view: {
						head: null,
						actions: [
							{ label: 'Create', form: 'create', tone: 'primary' },
							{ label: 'Resize', form: 'resize', tone: 'ghost' },
							{ label: 'Destroy', form: 'destroy', tone: 'danger' },
							{ label: 'Reboot', form: 'reboot', tone: 'primary' },
						],
						links: [{ label: 'Open', url: 'https://cloud.digitalocean.com' }],
					},
				},
			}),
		});
		const page = TestBed.inject(PageAction);
		await vi.waitFor(() => expect(c.screens.data()).toBeTruthy());
		await vi.waitFor(() => expect(page.actions().map((a) => a.t)).toEqual(['Reboot']));
		expect(c.viewButtons().map((a) => [a.t, a.primary, a.tone])).toEqual([
			['Resize', false, undefined],
			['Destroy', false, 'd'],
			['Reboot', true, undefined],
			['Open ↗', undefined, undefined],
		]);
		c.viewButtons()[0]?.run();
		expect(c.modal()?.form).toBe('resize');
		c.viewButtons()[3]?.run();
		expect(open).toHaveBeenCalledWith('https://cloud.digitalocean.com', '_blank', 'noopener');
		expect(router.navigate).not.toHaveBeenCalled();
		open.mockRestore();
		const form = make({ tab: 'list', tabAnswer: async () => ({ state: 'ok', data: { type: 'form', form: {} } }) });
		await vi.waitFor(() => expect(form.c.data()).toBeTruthy());
		expect(TestBed.inject(PageAction).actions()).toEqual([]);
	});
});

describe('the Cloudflare plan read', () => {
	function features(answer: unknown) {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: { productTab: vi.fn(async () => answer) } },
			],
		});
		return TestBed.runInInjectionContext(() =>
			injectPlanFeatures(
				() => 'proj_1',
				() => 'shop',
			),
		);
	}

	it('reads which features are on, and nothing from a refusal or a tab that is not a view', async () => {
		const on = features({
			state: 'ok',
			data: {
				type: 'view',
				view: {
					facts: [
						['waf', 'on', 'ok'],
						['argo', 'off', null],
					],
				},
			},
		});
		await vi.waitFor(() => expect(on()).toEqual({ waf: true, argo: false }));
		const refused = features({ state: 'error', message: 'No key' });
		const form = features({ state: 'ok', data: { type: 'form', form: {} } });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(refused()).toBeNull();
		expect(form()).toBeNull();
	});
});
