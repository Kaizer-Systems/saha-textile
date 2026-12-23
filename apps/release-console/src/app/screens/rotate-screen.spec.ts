import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { ROTATE_ROWS, type RotationView } from '@saha-textile/release-console-contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { RotateScreen } from './rotate-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';

import type { KitBlock } from '../kit/blocks';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	view: { data: () => unknown; isError: () => boolean; refetch: () => Promise<unknown> };
	grace: WritableSignal<boolean>;
	picked: () => string[];
	pin: WritableSignal<string>;
	confirmText: WritableSignal<string>;
	message: () => string;
	ready: () => boolean;
	makeLabel: () => string;
	notes: () => KitBlock[];
	lastChanged: () => KitBlock[];
	toneOf(r: (typeof ROTATE_ROWS)[number]): string;
	toggle(key: string): void;
	make(): Promise<void>;
	clearPrevious(): Promise<void>;
}
type Banner = Extract<KitBlock, { k: 'banner' }>;
type Card = Extract<KitBlock, { k: 'card' }>;

const state = (over: Partial<RotationView['state']> = {}): RotationView['state'] => ({
	pending: [],
	pendingAt: null,
	requestedAt: null,
	graceAt: null,
	graceNames: [],
	lastAt: null,
	lastChanged: [],
	...over,
});
const rotation = (over: Partial<RotationView> = {}): RotationView => ({
	environment: 'staging',
	tier: 'staging',
	state: state(),
	graceDaysLeft: null,
	...over,
});

function make(answer: RotationView | Error, env = 'staging', repo: unknown = undefined, ids = true) {
	const api = {
		rotation: vi.fn(async () => {
			if (answer instanceof Error) throw answer;
			return answer;
		}),
		rotate: vi.fn(async () => ({ state: state({ pending: ['keyfile'], lastChanged: ['MONGO_KEYFILE'] }) })),
		clearPreviousKeys: vi.fn(async () => undefined),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (ids ? 'proj_1' : null),
					repoId: () => (ids ? 'shop' : null),
					repo: () =>
						repo === undefined
							? { environments: [{ name: 'staging', label: 'Staging', cloudId: 'c1' }] }
							: repo,
				},
			},
		],
	});
	TestBed.overrideComponent(RotateScreen, { set: { imports: [], template: '' } });
	TestBed.inject(ConsoleState).setEnvironment(env);
	const fixture = TestBed.createComponent(RotateScreen);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Screen, api, router, page: TestBed.inject(PageAction) };
}

describe('the key rotation screen, drawn in the kit', () => {
	it('says an environment without a tier has nothing to rotate, by its label or its name, and offers no button', async () => {
		const labelled = make(rotation({ tier: null }));
		expect(labelled.c.notes()).toEqual([]);
		await vi.waitFor(() => expect(labelled.c.view.data()).toBeTruthy());
		expect((labelled.c.notes()[0] as Banner).t).toMatch(/^Staging has no server tier in Infisical to rotate\./);
		TestBed.tick();
		expect(labelled.page.actions()).toEqual([]);
		const unnamed = make(rotation({ tier: null }), 'qa', null);
		await vi.waitFor(() => expect(unnamed.c.view.data()).toBeTruthy());
		expect((unnamed.c.notes()[0] as Banner).t).toMatch(/^qa has no server tier/);
	});

	it('says why the record could not be read', async () => {
		const { c } = make(new Error('Infisical is down'));
		await vi.waitFor(() => expect(c.view.isError()).toBe(true));
		expect(c.notes()).toEqual([
			{ k: 'banner', tone: 'r', t: 'The rotation record could not be read. Infisical is down' },
		]);
	});

	it('names what waits for a deploy with rotation and the old keys kept, each with its way forward', async () => {
		const { c, api, router } = make(
			rotation({
				state: state({ pending: ['keyfile'], graceNames: ['JWT_SECRET'], graceAt: '2026-11-20T10:00:00Z' }),
				graceDaysLeft: 12,
			}),
		);
		await vi.waitFor(() => expect(c.notes()).toHaveLength(2));
		const [waiting, kept] = c.notes() as Banner[];
		expect(waiting).toMatchObject({
			tone: 'a',
			t: expect.stringContaining('Waiting for a deploy with rotation: Database keyfile.'),
		});
		waiting?.act?.run();
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'deploy'], {
			queryParams: { tab: 'staging' },
		});
		expect(kept).toMatchObject({
			tone: 'c',
			t: expect.stringMatching(/^Old keys are kept 12 more days\. JWT_SECRET, since/),
		});
		expect(kept?.act?.disabled).toBe(true);
		c.pin.set('123456');
		expect((c.notes()[1] as Banner).act?.disabled).toBe(false);
		(c.notes()[1] as Banner).act?.run();
		await vi.waitFor(() =>
			expect(c.message()).toBe('The old keys are blanked in Infisical; the next deploy carries the change.'),
		);
		expect(api.clearPreviousKeys).toHaveBeenCalledWith('proj_1', 'shop', 'staging', '123456');
		const overdue = make(rotation({ state: state({ pendingAt: '2026-11-20T10:00:00Z' }), graceDaysLeft: 0 }));
		await vi.waitFor(() => expect(overdue.c.notes()).toHaveLength(1));
		expect(overdue.c.notes()[0]).toMatchObject({
			tone: 'a',
			t: expect.stringMatching(/^The old keys have been kept 30 days: remove them now\./),
		});
	});

	it('shows the last change, names only, or that none is recorded', async () => {
		const none = make(rotation());
		expect((none.c.lastChanged()[0] as Card).items?.[0]).toEqual({ k: 'kv', pairs: [['Changed', 'not recorded']] });
		await vi.waitFor(() => expect(none.c.view.data()).toBeTruthy());
		expect(none.c.notes()).toEqual([]);
		const one = make(
			rotation({ state: state({ lastAt: '2026-11-20T10:00:00Z', lastChanged: ['REDIS_PASSWORD'] }) }),
		);
		await vi.waitFor(() => expect(one.c.view.data()).toBeTruthy());
		const items = (one.c.lastChanged()[0] as Card).items ?? [];
		expect((items[0] as { pairs: string[][] }).pairs[0]?.[0]).toBe('1 name');
		expect(items[1]).toEqual({ k: 'note', t: 'REDIS_PASSWORD' });
		const two = make(rotation({ state: state({ lastAt: '2026-11-20T10:00:00Z', lastChanged: ['A', 'B'] }) }));
		await vi.waitFor(() => expect(two.c.view.data()).toBeTruthy());
		expect(((two.c.lastChanged()[0] as Card).items?.[0] as { pairs: string[][] }).pairs[0]?.[0]).toBe('2 names');
	});

	it('colours what each value does: amber when it pauses or signs out, green when nothing changes', () => {
		const { c } = make(rotation());
		const row = (key: string) => ROTATE_ROWS.find((r) => r.key === key) as (typeof ROTATE_ROWS)[number];
		expect(c.toneOf(row('search'))).toBe('ta');
		expect(c.toneOf(row('mongo-app'))).toBe('tg');
		c.grace.set(false);
		expect(c.toneOf(row('sign-in'))).toBe('ta');
		expect(c.toneOf(row('mongo-app'))).toBe('m');
	});

	it('puts Make new values by the title, ready once something is picked, the name typed and the PIN in', async () => {
		const { c, api, page } = make(rotation());
		await vi.waitFor(() => {
			TestBed.tick();
			expect(page.actions()[0]).toMatchObject({ t: 'Make new values', primary: true, disabled: true });
		});
		c.toggle('keyfile');
		c.confirmText.set(' staging ');
		c.pin.set('123456');
		expect(c.ready()).toBe(true);
		TestBed.tick();
		expect(page.actions()[0]?.disabled).toBe(false);
		page.actions()[0]?.run();
		expect(c.makeLabel()).toBe('Making new values…');
		await vi.waitFor(() => expect(c.message()).toContain('then use Live deploy'));
		expect(api.rotate).toHaveBeenCalledWith('proj_1', 'shop', 'staging', {
			pin: '123456',
			confirm: 'staging',
			ids: ['keyfile'],
			grace: true,
		});
		expect(c.picked()).toEqual([]);
		expect(c.makeLabel()).toBe('Make new values');
		api.rotate.mockRejectedValueOnce(new Error('Wrong PIN'));
		await c.make();
		expect(c.message()).toBe('Wrong PIN');
	});

	it('asks nothing without a project or repository, and sends empty ids when told to act anyway', async () => {
		const { c, api } = make(rotation(), 'staging', undefined, false);
		expect(api.rotation).not.toHaveBeenCalled();
		await c.view.refetch();
		expect(api.rotation).toHaveBeenCalledWith('', '', 'staging');
		await c.make();
		expect(api.rotate).toHaveBeenCalledWith('', '', 'staging', expect.objectContaining({ ids: [] }));
		await c.clearPrevious();
		expect(api.clearPreviousKeys).toHaveBeenCalledWith('', '', 'staging', '');
	});
});
