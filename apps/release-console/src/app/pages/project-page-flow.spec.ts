import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ProjectPage, attentionTone } from './project-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';
import { CONSOLE_MENU } from '../menu/console-menu.data';
import { SettingsCheck } from '../shared/setting-check';

import type { KitBlock, KitButton } from '../kit/blocks';
import type { Repository } from '@saha-textile/release-console-contracts';

/** The page's members these tests use (protected on the component). */
interface Page {
	title: () => string;
	settingsTab: () => string;
	headIcon: () => string;
	removeMessage: () => string;
	attention: { data: () => unknown };
	audit: { data: () => unknown };
	actions: () => KitButton[];
	blocks: () => KitBlock[];
	repoRows: () => Repository[][];
	knownPage: () => boolean;
	repoPairs(r: Repository): [string, string][];
	envRows: () => Array<{ runsOn: string | null; domains: string; secrets: string | null }>;
	menusOf(r: Repository): string;
	openRepo(repoId: string): void;
	remove(e: Event, typed: string): Promise<void>;
}

const REPO = {
	id: 'shop',
	name: 'shop',
	role: 'storefront',
	menus: [],
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/shop' },
	edge: [{ id: 'e1', vendor: 'cloudflare', zones: ['shop.test'] }],
	cloud: [{ id: 'c1', vendor: 'digitalocean' }],
	secrets: [{ id: 's1', vendor: 'infisical' }],
	environments: [
		{
			name: 'staging',
			label: 'Staging',
			cloudId: 'c1',
			secretsId: 's1',
			domains: ['a.test', 'b.test'],
			secretsPath: '/',
		},
		{ name: 'local', label: 'Local', cloudId: null, secretsId: null, domains: [], secretsPath: '' },
	],
};
const BARE = {
	id: 'admin',
	name: 'admin',
	role: '',
	menus: [],
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/admin' },
	edge: [{ id: 'e2', vendor: 'cloudflare', zones: [] }],
	cloud: [],
	secrets: [],
	environments: [{ name: 'local', label: 'Local', cloudId: null, secretsId: null, domains: [], secretsPath: '' }],
};
const PROJECT = { id: 'proj_1', name: 'Saha Textile', keys: [], repositories: [REPO] };

function make(
	inputs: Record<string, unknown>,
	options: { project?: unknown; api?: Record<string, unknown>; drawn?: boolean } = {},
) {
	const api = {
		attention: vi.fn(async () => []),
		audit: vi.fn(async () => []),
		removeProject: vi.fn(async () => undefined),
		...options.api,
	};
	const router = { navigate: vi.fn(async () => true) };
	const project = 'project' in options ? options.project : PROJECT;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (project ? 'proj_1' : null),
					project: () => project,
					projects: { isSuccess: () => true },
				},
			},
		],
	});
	if (!options.drawn) TestBed.overrideComponent(ProjectPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ProjectPage);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Page, api, router, fixture };
}
const submit = () => ({ preventDefault: vi.fn() }) as unknown as Event;

describe('the project page', () => {
	it('names each page and settings tab, with its icon, and falls back for a page it does not know', () => {
		const settings = make({ page: 'settings', tab: 'menus' });
		// The approved frame titles every tab "Project settings"; the tabs say which one is open.
		expect(settings.c.title()).toBe('Project settings');
		expect(settings.c.headIcon()).toBe('tabler/list-details');
		const unknownTab = make({ page: 'settings', tab: 'nope' });
		expect(unknownTab.c.settingsTab()).toBe('connections');
		expect(make({ page: 'settings' }).c.title()).toBe('Project settings');
		expect(make({}).c.title()).toBe('Project overview');
		const audit = make({ page: 'audit' });
		expect(audit.c.title()).toBe('Audit');
		expect(audit.c.headIcon()).toBe('tabler/history');
		const stray = make({ page: 'stray' });
		expect(stray.c.title()).toBe('Project overview');
		expect(stray.c.headIcon()).toBe('tabler/layout-dashboard');
	});

	it('reads what needs attention on its page, and lists each environment with where it runs', async () => {
		const { c, api } = make({ page: 'attention' });
		await vi.waitFor(() => expect(c.attention.data()).toEqual([]));
		expect(api.attention).toHaveBeenCalledWith('proj_1');
		expect(c.envRows()).toEqual([
			expect.objectContaining({ runsOn: 'digitalocean', domains: 'a.test, b.test', secrets: 'infisical' }),
			expect.objectContaining({ runsOn: null, domains: '—', secrets: null }),
		]);
		expect(make({ page: 'attention' }, { project: null }).c.envRows()).toEqual([]);
	});

	it('tones each kind of Attention row, and names a repository menus', () => {
		const { c, router } = make({});
		expect(['key-expired', 'ci-failed', 'key-expiring', 'approval-waiting', 'other'].map(attentionTone)).toEqual([
			'r',
			'r',
			'a',
			'a',
			'c',
		]);
		const known = Object.keys(CONSOLE_MENU.screens)[0] as string;
		const label = CONSOLE_MENU.screens[known]?.label;
		expect(c.menusOf({ ...REPO, menus: [known, 'own-menu'] } as unknown as Repository)).toBe(`${label}, own-menu`);
		expect(c.menusOf(REPO as unknown as Repository)).toBe('none');
		c.openRepo('shop');
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview']);
	});

	it('draws the overview as cards two to a row, each with its key-values and the way in', () => {
		const three = { ...PROJECT, repositories: [REPO, BARE, REPO] };
		const { c, router } = make({}, { project: three });
		expect(c.repoRows().map((row) => row.map((r) => r.id))).toEqual([['shop', 'admin'], ['shop']]);
		expect(c.knownPage()).toBe(false);
		expect(c.blocks()).toEqual([]);
		expect(c.repoPairs(REPO as unknown as Repository)).toEqual([
			['Is', 'storefront'],
			['Source code', 'Kaizer-Systems/shop'],
			['Runs on', 'DigitalOcean'],
			['Edge', 'Cloudflare'],
		]);
		expect(c.repoPairs(BARE as unknown as Repository)).toEqual([
			['Is', '—'],
			['Source code', 'Kaizer-Systems/admin'],
			['Runs on', 'this computer only'],
			['Edge', 'Cloudflare'],
		]);
		// The title repeats the first repository's way in (the approved frame's "Open repository ›").
		c.actions()[0]?.run();
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview']);
		expect(
			make({ page: 'connections' })
				.c.actions()
				.map((a) => a.t),
		).toEqual(['Open repository ›']);
		expect(make({ page: 'audit' }).c.knownPage()).toBe(true);
		expect(make({ page: 'audit' }).c.actions()).toEqual([]);
		expect(make({}, { project: { ...PROJECT, repositories: [] } }).c.actions()).toEqual([]);
		const none = make({}, { project: null });
		expect(none.c.blocks()).toEqual([]);
		expect(none.c.repoRows()).toEqual([]);
	});

	it('lists repositories, environments and menus, each row opening what it names', () => {
		const two = { ...PROJECT, repositories: [REPO, BARE] };
		const repos = make({ page: 'repositories' }, { project: two });
		const table = (b: KitBlock[]) =>
			(b[0] as Extract<KitBlock, { k: 'card' }>).items?.[0] as Extract<
				NonNullable<Extract<KitBlock, { k: 'card' }>['items']>[number],
				{ k: 'table' }
			>;
		const t = table(repos.c.blocks());
		expect(t.rows.map((r) => r.cells.map((x) => x.t))).toEqual([
			[
				'shop · storefront',
				'GitHub · Kaizer-Systems/shop',
				'Staging, Local',
				'DigitalOcean',
				'Cloudflare shop.test',
				'Infisical Cloud',
				'Open ›',
			],
			[
				'admin',
				'GitHub · Kaizer-Systems/admin',
				'Local',
				'this computer only',
				'Cloudflare',
				'no manager',
				'Open ›',
			],
		]);
		t.rows[1]?.cells[6]?.act?.();
		expect(repos.router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'admin', 'overview']);
		t.open?.(t.rows[0] as never);
		expect(repos.router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview']);
		const noRepos = make({ page: 'repositories' }, { project: { ...PROJECT, repositories: [] } });
		expect(table(noRepos.c.blocks()).rows).toEqual([]);
		const envs = table(make({ page: 'environments' }).c.blocks());
		expect(envs.rows.map((r) => r.cells.map((x) => x.t))).toEqual([
			['Staging', 'shop', 'DigitalOcean', 'a.test, b.test', 'Infisical Cloud · /'],
			['Local', 'shop', 'this computer', '—', 'no manager'],
		]);
		const noPath = { ...REPO, environments: [{ ...REPO.environments[0], secretsPath: '' }] };
		const plain = table(
			make(
				{ page: 'settings', tab: 'environments' },
				{ project: { ...PROJECT, repositories: [noPath] } },
			).c.blocks(),
		);
		expect(plain.rows[0]?.cells[4]?.t).toBe('Infisical Cloud');
		const menus = table(make({ page: 'settings', tab: 'menus' }).c.blocks());
		expect(menus.rows[0]?.cells.map((x) => x.t)).toEqual(['shop', 'none']);
		expect(
			table(make({ page: 'settings', tab: 'menus' }, { project: { ...PROJECT, repositories: [] } }).c.blocks())
				.rows,
		).toEqual([]);
		expect(make({ page: 'settings', tab: 'connections' }).c.actions()).toEqual([]);
	});

	it('says what needs the owner, with their tones and links', async () => {
		const items = [
			{ kind: 'key-expired', title: 'Key expired', repositoryId: 'shop', detail: 'renew it' },
			{ kind: 'ci-failed', title: 'CI failed', repositoryId: null, detail: 'https://github.com/run/1' },
		];
		const att = make({ page: 'attention' }, { api: { attention: vi.fn(async () => items) } });
		const card = () => att.c.blocks()[0] as Extract<KitBlock, { k: 'card' }>;
		expect(card().items).toEqual([{ k: 'note', t: 'Checking keys and pipelines…' }]);
		await vi.waitFor(() => expect(att.c.attention.data()).toEqual(items));
		const rows = (card().items?.[0] as { rows: Array<{ cells: unknown[] }> }).rows;
		expect(rows.map((r) => r.cells)).toEqual([
			[{ t: 'Key expired', pill: 'r' }, { t: 'shop' }, { t: 'renew it' }],
			[
				{ t: 'CI failed', pill: 'r' },
				{ t: 'project' },
				{ t: 'open on GitHub ↗', href: 'https://github.com/run/1' },
			],
		]);
	});

	it('lists who did what in the project, by person', async () => {
		const entries = [
			{
				at: '2026-12-01T10:00:00.000Z',
				projectId: 'proj_1',
				action: 'key-linked',
				detail: 'GitHub linked',
				who: { id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: null },
			},
		];
		const audit = vi.fn(async () => entries);
		const { fixture } = make({ page: 'audit' }, { api: { audit }, drawn: true });
		const el = fixture.nativeElement as HTMLElement;
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.textContent).toContain('Asha Roy');
		});
		expect(audit).toHaveBeenCalledWith('proj_1');
		expect(el.textContent).toContain('Saha Textile · who did what, newest first');
		expect([...el.querySelectorAll('th')].map((h) => h.textContent)).toEqual(['When', 'Who', 'Action', 'Detail']);
	});

	it('takes its title actions from the open settings tab (Connections sets Link and check)', () => {
		const { c, fixture } = make({ page: 'settings' });
		expect(c.actions()).toEqual([]);
		const link = { t: 'Link and check', primary: true, run: vi.fn() };
		fixture.debugElement.injector.get(PageAction).actions.set([link]);
		expect(c.actions()).toEqual([link]);
	});

	it('on the console’s server, removes the project only with the device check (owner msg 66)', async () => {
		const { c, api } = make({ page: 'settings', tab: 'remove' });
		const check = vi.spyOn(TestBed.inject(SettingsCheck), 'check').mockResolvedValueOnce(null);
		await c.remove(submit(), 'Saha Textile');
		expect(api.removeProject).not.toHaveBeenCalled();
		check.mockResolvedValueOnce({ pin: '135790' });
		await c.remove(submit(), 'Saha Textile');
		expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Remove Saha Textile', danger: true }));
		expect(api.removeProject).toHaveBeenCalledWith('proj_1', { pin: '135790' });
	});

	it('removes the project only when its name is typed, and says why it could not', async () => {
		const { c, api, router } = make({ page: 'settings', tab: 'remove' });
		await c.remove(submit(), 'Wrong name');
		expect(c.removeMessage()).toBe('Type the project name exactly: Saha Textile');
		expect(api.removeProject).not.toHaveBeenCalled();
		await c.remove(submit(), ' Saha Textile ');
		expect(api.removeProject).toHaveBeenCalledWith('proj_1', {});
		expect(router.navigate).toHaveBeenCalledWith(['/console', 'projects']);
		api.removeProject.mockRejectedValueOnce(new Error('Not allowed'));
		await c.remove(submit(), 'Saha Textile');
		expect(c.removeMessage()).toBe('Not allowed');
		const none = make({ page: 'settings', tab: 'remove' }, { project: null });
		await none.c.remove(submit(), 'Saha Textile');
		expect(none.api.removeProject).not.toHaveBeenCalled();
	});

	it('asks for the removal once when Remove is pressed twice, and its button is off meanwhile', async () => {
		const { c, api, fixture } = make({ page: 'settings', tab: 'remove' }, { drawn: true });
		const button = () =>
			(fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[type="submit"]');
		let answer = (): void => undefined;
		api.removeProject.mockImplementationOnce(() => new Promise((done) => (answer = () => done(undefined))));
		const first = c.remove(submit(), 'Saha Textile');
		await vi.waitFor(() => expect(api.removeProject).toHaveBeenCalledOnce());
		fixture.detectChanges();
		expect(button()?.disabled).toBe(true);
		await c.remove(submit(), 'Saha Textile');
		answer();
		await first;
		fixture.detectChanges();
		expect(api.removeProject).toHaveBeenCalledOnce();
		expect(button()?.disabled).toBe(false);
	});

	it('says a repository without an edge has none, and an Attention it could not read has no rows', async () => {
		const plain = { ...BARE, edge: [] };
		const { c } = make({ page: 'repositories' }, { project: { ...PROJECT, repositories: [plain] } });
		expect(c.repoPairs(plain as unknown as Repository)[3]).toEqual(['Edge', '—']);
		const rows = (c.blocks()[0] as Extract<KitBlock, { k: 'card' }>).items?.[0] as {
			rows: Array<{ cells: Array<{ t: string }> }>;
		};
		expect(rows.rows[0]?.cells[4]?.t).toBe('—');
		const att = make(
			{ page: 'attention' },
			{ api: { attention: vi.fn(async () => Promise.reject(new Error('down'))) } },
		);
		await vi.waitFor(() =>
			expect((att.c.blocks()[0] as Extract<KitBlock, { k: 'card' }>).items?.[0]).toMatchObject({
				k: 'table',
				rows: [],
			}),
		);
	});
});
