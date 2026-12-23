import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ConsolePage } from './console-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

import type { KitBlock, KitButton } from '../kit/blocks';
import type { Project } from '@saha-textile/release-console-contracts';

/** The page's members these tests use (protected on the component). */
interface Page {
	workspaces: () => string[];
	heading: () => string;
	headActions: () => KitButton[];
	settingsActions: KitButton[];
	blocks: () => KitBlock[];
	counts: { data: () => unknown };
	audit: { data: () => unknown };
	lockNow(): void;
	removePassword(pin: string): Promise<void>;
	signInMessage: () => string;
	pinMessage: () => string;
	projectName(id: string | null): string;
	cloudsOf(p: Project): string[];
	edgesOf(p: Project): string[];
	savePassword(e: Event): Promise<void>;
	choose(method: 'pin' | 'password', pin: string): Promise<void>;
	changePin(e: Event, current: string, next: string): Promise<void>;
}

const PROJECT = {
	id: 'proj_1',
	name: 'Saha Textile',
	workspace: 'Own',
	repositories: [
		{ cloud: [{ vendor: 'digitalocean' }], edge: [{ vendor: 'cloudflare' }] },
		{ cloud: [{ vendor: 'digitalocean' }], edge: [] },
	],
} as unknown as Project;

const FULL = {
	id: 'shop',
	name: 'Shop',
	workspace: 'Clients',
	repositories: [
		{
			sourceCode: { vendor: 'github' },
			environments: [
				{ name: 'local', label: 'Local', cloudId: null },
				{ name: 'staging', label: 'Staging', cloudId: 'do' },
			],
			cloud: [{ vendor: 'digitalocean' }],
			edge: [{ vendor: 'cloudflare' }],
		},
		{
			sourceCode: { vendor: 'github' },
			environments: [{ name: 'local', label: 'Local', cloudId: null }],
			cloud: [],
			edge: [],
		},
	],
} as unknown as Project;
const SOLO = {
	id: 'solo',
	name: 'Solo',
	workspace: 'Own',
	repositories: [{ sourceCode: { vendor: 'gitlab' }, environments: [], cloud: [], edge: [] }],
} as unknown as Project;

function make(projects: Project[] | null, page = 'settings', more: Record<string, unknown> = {}) {
	const api = {
		lockStatus: vi.fn(async () => ({})),
		attentionCounts: vi.fn(async () => ({})),
		audit: vi.fn(async () => []),
		lockNow: vi.fn(async () => undefined),
		removePassword: vi.fn(async () => undefined),
		setPassword: vi.fn(async () => undefined),
		setPreferred: vi.fn(async () => undefined),
		changePin: vi.fn(async () => undefined),
		...more,
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: { projects: { data: () => (projects ? { projects } : undefined) } },
			},
		],
	});
	TestBed.overrideComponent(ConsolePage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ConsolePage);
	fixture.componentRef.setInput('page', page);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Page, api, router };
}
/** A sign-in form with the boxes it is given. */
function form(values: Record<string, string>): { event: Event; reset: ReturnType<typeof vi.fn> } {
	const el = document.createElement('form');
	for (const [name, value] of Object.entries(values))
		el.appendChild(Object.assign(document.createElement('input'), { name, value }));
	const reset = vi.fn();
	el.reset = reset;
	return { event: { preventDefault: vi.fn(), target: el } as unknown as Event, reset };
}

describe('the console page', () => {
	it('names projects, their workspaces, clouds and edges, before and after the list is read', () => {
		const none = make(null);
		expect(none.c.workspaces()).toEqual([]);
		expect(none.c.projectName('proj_1')).toBe('proj_1');
		const { c } = make([PROJECT]);
		expect(c.workspaces()).toEqual(['Own']);
		expect(c.projectName('proj_1')).toBe('Saha Textile');
		expect(c.projectName(null)).toBe('Console');
		expect(c.cloudsOf(PROJECT)).toEqual(['digitalocean']);
		expect(c.edgesOf(PROJECT)).toEqual(['cloudflare']);
	});

	it('saves a password only when it is long enough and typed twice', async () => {
		const { c, api } = make([PROJECT]);
		await c.savePassword(form({ pin: '123456', password: 'short', again: 'short' }).event);
		expect(c.signInMessage()).toBe('Use 12 or more characters.');
		await c.savePassword(form({ pin: '123456', password: 'long enough here' }).event);
		expect(c.signInMessage()).toBe('The two passwords differ.');
		const good = form({ pin: '123456', password: 'long enough here', again: 'long enough here' });
		await c.savePassword(good.event);
		expect(api.setPassword).toHaveBeenCalledWith('123456', 'long enough here');
		expect(c.signInMessage()).toBe('Password saved.');
		expect(good.reset).toHaveBeenCalled();
		await c.choose('pin', '123456');
		expect(c.signInMessage()).toBe('The lock screen now opens with the PIN.');
		await c.choose('password', '123456');
		expect(c.signInMessage()).toBe('The lock screen now opens with the password.');
	});

	it('changes the PIN when both are six digits, and says when it is refused', async () => {
		const { c, api } = make([PROJECT]);
		await c.changePin(form({}).event, '123', '654321');
		expect(c.pinMessage()).toBe('Both PINs are 6 digits.');
		await c.changePin(form({}).event, '123456', '65');
		expect(c.pinMessage()).toBe('Both PINs are 6 digits.');
		const ok = form({});
		await c.changePin(ok.event, '123456', '654321');
		expect(api.changePin).toHaveBeenCalledWith('123456', '654321');
		expect(c.pinMessage()).toBe('PIN changed.');
		expect(ok.reset).toHaveBeenCalled();
		api.changePin.mockRejectedValueOnce(new Error('Wrong PIN'));
		await c.changePin(form({}).event, '123456', '654321');
		expect(c.pinMessage()).toBe('Wrong PIN');
	});

	it('titles each page as the approved frames do, with Add a project and Change PIN by the title', () => {
		const projects = make([FULL], 'projects');
		expect(projects.c.heading()).toBe('All projects');
		projects.c.headActions()[0]?.run();
		expect(projects.router.navigate).toHaveBeenCalledWith(['/console', 'add']);
		expect(make([FULL], 'attention').c.heading()).toBe('Attention');
		expect(make([FULL], 'attention').c.headActions()).toEqual([]);
		expect(make([FULL], 'audit').c.heading()).toBe('Audit');
		expect(make([FULL], 'audit').c.headActions()).toEqual([]);
		// Change PIN by the title sends the form below it; without the form drawn it does nothing.
		const settings = make([FULL]);
		expect(settings.c.settingsActions.map((a) => a.t)).toEqual(['Change PIN']);
		expect(() => settings.c.settingsActions[0]?.run()).not.toThrow();
	});

	it('draws a card per project, workspace by workspace, and the empty state before the first', () => {
		const { c, router } = make([SOLO, FULL], 'projects');
		const cards = c.blocks() as Array<Extract<KitBlock, { k: 'card' }>>;
		expect(cards.map((b) => b.title)).toEqual(['Solo', 'Shop']);
		expect(cards[1]?.items?.[0]).toEqual({
			k: 'kv',
			pairs: [
				['Workspace', 'Clients'],
				['Source code', 'GitHub · 2 repos'],
				['Environments', 'Local Staging'],
				['Cloud', 'DigitalOcean'],
				['Edge and DNS', 'Cloudflare'],
			],
		});
		expect(cards[0]?.items?.[0]).toMatchObject({
			pairs: [
				['Workspace', 'Own'],
				['Source code', 'GitLab · 1 repo'],
				['Environments', ''],
				['Cloud', 'this computer'],
				['Edge and DNS', '—'],
			],
		});
		cards[1]?.buttons?.[0]?.run();
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'shop', 'overview']);
		expect(make(null, 'projects').c.blocks()).toEqual([]);
		const none = make([], 'projects');
		const empty = (none.c.blocks()[0] as Extract<KitBlock, { k: 'card' }>).empty;
		expect(empty?.title).toBe('No projects yet.');
		empty?.act?.run();
		expect(none.router.navigate).toHaveBeenCalledWith(['/console', 'add']);
	});

	it('lists what needs the owner per project, by count only, each row opening its Attention', async () => {
		const counts = [
			{ projectId: 'shop', name: 'Shop', count: 2 },
			{ projectId: 'solo', name: 'Solo', count: 0 },
		];
		const { c, router } = make([FULL], 'attention', { attentionCounts: vi.fn(async () => counts) });
		const card = () => c.blocks()[0] as Extract<KitBlock, { k: 'card' }>;
		expect(card().items).toEqual([{ k: 'note', t: 'Asking each project…' }]);
		await vi.waitFor(() => expect(c.counts.data()).toEqual(counts));
		const table = card().items?.[0] as Extract<
			NonNullable<Extract<KitBlock, { k: 'card' }>['items']>[number],
			{ k: 'table' }
		>;
		expect(table.rows.map((r) => r.cells.slice(0, 2))).toEqual([
			[{ t: 'Shop' }, { t: '2 items', pill: 'a' }],
			[{ t: 'Solo' }, { t: 'nothing', pill: 'g' }],
		]);
		table.rows[0]?.cells[2]?.act?.();
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'shop', 'attention']);
		table.open?.(table.rows[1] as never);
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'solo', 'attention']);
		const none = make([FULL], 'attention', {
			attentionCounts: vi.fn(async () => Promise.reject(new Error('offline'))),
		});
		await vi.waitFor(() =>
			expect(none.c.blocks()[0]).toMatchObject({ items: [{ k: 'table', rows: [] }, expect.anything()] }),
		);
	});

	it('lists who did what across the console, newest first', async () => {
		const entries = [
			{ at: '2026-12-01T10:00:00.000Z', projectId: 'shop', action: 'key-linked', detail: 'GitHub linked' },
			{ at: '2026-12-01T09:00:00.000Z', projectId: null, action: 'unlock', detail: 'The console was unlocked' },
		];
		const { c } = make([FULL], 'audit', { audit: vi.fn(async () => entries) });
		const table = () =>
			(c.blocks()[0] as Extract<KitBlock, { k: 'card' }>).items?.[0] as {
				rows: Array<{ cells: Array<{ t: string }> }>;
				empty: string;
			};
		expect(table().empty).toBe('Reading the audit…');
		await vi.waitFor(() => expect(c.audit.data()).toEqual(entries));
		expect(table().rows.map((r) => r.cells.slice(1).map((x) => x.t))).toEqual([
			['Shop', 'key-linked', 'GitHub linked'],
			['Console', 'unlock', 'The console was unlocked'],
		]);
		expect(table().empty).toBe('Nothing has happened yet.');
	});

	it('locks now, and removes the password with the PIN', async () => {
		const { c, api } = make([FULL]);
		c.lockNow();
		expect(api.lockNow).toHaveBeenCalled();
		await c.removePassword('123456');
		expect(api.removePassword).toHaveBeenCalledWith('123456');
		expect(c.signInMessage()).toBe('Password removed; the PIN stays the way in.');
	});

	it('says why a sign-in change was refused', async () => {
		const { c } = make([FULL], 'settings', {
			setPreferred: vi.fn(async () => Promise.reject(new Error('Wrong PIN'))),
		});
		await c.choose('pin', '000000');
		expect(c.signInMessage()).toBe('Wrong PIN');
	});
});
