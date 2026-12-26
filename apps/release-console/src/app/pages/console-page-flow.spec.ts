import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsolePage } from './console-page';
import { ConsoleMoveCard } from '../console-move/move-card';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

import type { KitBlock, KitButton } from '../kit/blocks';
import type { Project } from '@saha-textile/release-console-contracts';

/** The page's members these tests use (protected on the component). */
interface Page {
	workspaces: () => string[];
	heading: () => string;
	headActions: () => KitButton[];
	blocks: () => KitBlock[];
	counts: { data: () => unknown };
	audit: { data: () => unknown };
	lockNow(): void;
	nameOf(id: string | null): string;
	cloudsOf(p: Project): string[];
	edgesOf(p: Project): string[];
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
/** The page with its real template, on a computer or a phone. */
function draw(page: string, more: Record<string, unknown> = {}, phone = false) {
	const api = {
		lockStatus: vi.fn(async () => ({ account: null })),
		accounts: vi.fn(async () => [
			{
				id: 'asha-asha-asha-asha',
				name: 'Asha Roy',
				photo: null,
				email: 'asha@example.com',
				login: 'asha',
				signsInWith: ['PIN'],
				lastSignIn: null,
				current: true,
			},
		]),
		consolePlace: vi.fn(async () => null),
		moveStatus: vi.fn(async () => null),
		attentionCounts: vi.fn(async () => []),
		lockNow: vi.fn(async () => undefined),
		...more,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: ConsoleContext, useValue: { projects: { data: () => ({ projects: [FULL] }) } } },
		],
	});
	TestBed.overrideComponent(ConsoleMoveCard, { set: { imports: [], template: '' } });
	TestBed.inject(ConsoleSession).set('token-1');
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(ConsolePage);
	fixture.componentRef.setInput('page', page);
	const el = fixture.nativeElement as HTMLElement;
	return {
		api,
		until: async (words: string) => {
			await vi.waitFor(() => {
				fixture.detectChanges();
				expect(el.textContent?.replace(/\s+/g, ' ')).toContain(words);
			});
			return el;
		},
	};
}

afterEach(() => sessionStorage.clear());

describe('the console page', () => {
	it('names projects, their workspaces, clouds and edges, before and after the list is read', () => {
		const none = make(null);
		expect(none.c.workspaces()).toEqual([]);
		expect(none.c.nameOf('proj_1')).toBe('proj_1');
		const { c } = make([PROJECT]);
		expect(c.workspaces()).toEqual(['Own']);
		expect(c.nameOf('proj_1')).toBe('Saha Textile');
		expect(c.nameOf(null)).toBe('Console');
		expect(c.cloudsOf(PROJECT)).toEqual(['digitalocean']);
		expect(c.edgesOf(PROJECT)).toEqual(['cloudflare']);
	});

	it('titles each page as the approved frames do, with Add a project by the title', () => {
		const projects = make([FULL], 'projects');
		expect(projects.c.heading()).toBe('All projects');
		projects.c.headActions()[0]?.run();
		expect(projects.router.navigate).toHaveBeenCalledWith(['/console', 'add']);
		expect(make([FULL], 'attention').c.heading()).toBe('Attention');
		expect(make([FULL], 'attention').c.headActions()).toEqual([]);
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

	it('lists who did what across the console, each row with its project and its person', async () => {
		const entries = [
			{
				at: '2026-12-01T10:00:00.000Z',
				projectId: 'shop',
				action: 'key-linked',
				detail: 'GitHub linked',
				who: { id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: null },
			},
			{
				at: '2026-12-01T09:00:00.000Z',
				projectId: null,
				action: 'pin-set',
				detail: 'The PIN was set',
				who: null,
			},
		];
		const { until } = draw('audit', { audit: vi.fn(async () => entries) });
		const el = await until('Asha Roy');
		expect(el.querySelector('h1')?.textContent).toContain('Audit');
		const rows = [...el.querySelectorAll('tbody tr')].map((r) =>
			[...r.querySelectorAll('td')].slice(1).map((c) => c.textContent?.trim()),
		);
		expect(rows).toEqual([
			['Asha Roy', 'Shop', 'key-linked', 'GitHub linked'],
			['before accounts', 'Console', 'pin-set', 'The PIN was set'],
		]);
	});

	it('has the accounts, the lock and the move on Console settings, on a computer and a phone', async () => {
		for (const phone of [false, true]) {
			const { api, until } = draw('settings', {}, phone);
			const el = await until('Asha Roy');
			expect(el.textContent).toContain('The console locks when this tab closes');
			// The PIN and the password are each person's own now, on their Profile.
			expect(el.textContent).not.toContain('Change PIN');
			const lock = [...el.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Lock now');
			expect(lock).toHaveLength(1);
			lock[0]?.click();
			expect(api.lockNow).toHaveBeenCalledTimes(1);
		}
	});

	it('has each person’s Profile', async () => {
		const el = await draw('profile').until('Reading your profile…');
		expect(el.querySelector('h1')?.textContent).toContain('Profile');
	});
});
