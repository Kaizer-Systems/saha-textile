import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SecretsScreen, tierOf } from './secrets-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { SecretDrafts } from '../data/secret-drafts';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { SettingsCheck } from '../shared/setting-check';

import type { KitBlock, KitRow } from '../kit/blocks';
import type { Repository } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	envLabel: () => string;
	onServer: () => boolean;
	place: () => unknown;
	later: () => unknown;
	unplaced: () => unknown;
	placeLabel: () => string;
	shown: () => Array<{ folder: string; rows: unknown[] }>;
	problems: () => number;
	tierIcon: () => string;
	waiting: () => unknown[];
	groups: () => Array<{ folder: string; names: string[] }>;
	fill: () => Array<{ name: string; place: string }>;
	fillsThis: () => boolean;
	saving: WritableSignal<boolean>;
	busy: WritableSignal<boolean>;
	pin: WritableSignal<string>;
	confirmName: WritableSignal<string>;
	message: () => string;
	copied: () => boolean;
	filling: WritableSignal<boolean>;
	fillError: () => string;
	results: () => unknown[];
	view: { data: () => unknown };
	places: { data: () => unknown };
	stateOfRow(row: object): { cls: string; word: string };
	folderIcon(folder: string): string;
	readAt(iso: string): string;
	fresh(): void;
	draftOf(folder: string, name: string): string;
	isOpen(folder: string, name: string): boolean;
	edit(folder: string, name: string): void;
	undo(folder: string, name: string): void;
	type(folder: string, name: string, value: string): void;
	discardAll(): void;
	openSave(): void;
	closeSave(): void;
	openSettings(): void;
	useFill(): Promise<void>;
	copy(text: string): void;
	ready(): boolean;
	save(e: Event): Promise<void>;
	unsaved(e: Event): void;
	waitingWords: () => string;
	head: () => KitBlock[];
	notes: () => KitBlock[];
	sections: () => Array<{ folder: string; blocks: KitBlock[]; open: string[] }>;
	elsewhere: () => KitBlock[];
}

const env = (name: string, over: object = {}) => ({
	name,
	label: name.toUpperCase(),
	cloudId: null,
	domains: [],
	secretsId: null,
	secretsPath: '',
	branch: '',
	...over,
});
const REPO = {
	id: 'shop',
	name: 'shop',
	role: '',
	sourceCode: { vendor: 'github', repository: 'Own/Shop', keyId: null },
	environments: [
		env('local', { secretsId: 'inf', secretsPath: 'saha-textile-local/dev' }),
		env('staging', { cloudId: 'do', secretsId: 'inf', secretsPath: 'saha-textile-staging/staging/api' }),
		env('production', { cloudId: 'do' }),
		env('qa', { secretsId: 'vault', secretsPath: 'kv/qa' }),
		env('development', { cloudId: 'do', secretsId: 'inf', secretsPath: 'not a place' }),
		env('preview', { cloudId: 'do' }),
	],
	cloud: [],
	edge: [],
	secrets: [
		{ id: 'inf', vendor: 'infisical', address: '', keyIds: [] },
		{ id: 'vault', vendor: 'vault', address: 'https://vault.example.com', keyIds: [] },
	],
	menus: [],
} as unknown as Repository;

const VIEW = {
	tier: 'staging',
	project: 'saha-textile-staging',
	environment: 'staging',
	folder: '/',
	at: '2026-11-20T10:00:00Z',
	errors: [],
	folders: [
		{
			folder: 'api',
			rows: [
				{ name: 'A', state: 'set', optional: false },
				{ name: 'B', state: 'empty', optional: true },
				{ name: 'C', state: 'missing', optional: false },
			],
		},
		{ folder: 'shop', rows: [{ name: 'D', state: 'set', optional: false }] },
	],
};
const PLACES = {
	repository: 'own/shop',
	places: [
		{ tier: 'production', project: 'saha-textile-production', environment: 'prod' },
		{ tier: 'development', project: 'saha-textile-development', environment: 'dev' },
	],
};

function make(
	environment: string,
	options: {
		repo?: Repository | null;
		ids?: boolean;
		tab?: string;
		view?: unknown;
		places?: unknown;
		phone?: boolean;
		secrets?: () => Promise<unknown>;
	} = {},
) {
	const repo = signal(options.repo === undefined ? REPO : options.repo);
	const api = {
		secrets: vi.fn(options.secrets ?? (async () => (options.view ?? VIEW) as unknown)),
		secretsPlaces: vi.fn(async () => (options.places ?? PLACES) as unknown),
		saveSecrets: vi.fn(async () => ({
			results: [
				{ folder: 'api', names: ['A', 'C'], saved: true, error: null },
				{ folder: 'shop', names: ['D'], saved: false, error: 'Login expired.' },
			],
		})),
		updateRepository: vi.fn(async (_projectId: string, _repo: unknown, _was: unknown) => undefined),
	};
	const refetch = vi.fn(async () => undefined);
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{ provide: Viewport, useValue: { phone: signal(options.phone ?? false) } },
			PageAction,
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (options.ids === false ? null : 'proj_1'),
					repoId: () => (options.ids === false ? null : 'shop'),
					repo,
					projects: { refetch },
				},
			},
		],
	});
	TestBed.overrideComponent(SecretsScreen, { set: { imports: [], template: '' } });
	TestBed.inject(ConsoleState).setEnvironment(environment);
	const fixture = TestBed.createComponent(SecretsScreen);
	if (options.tab) fixture.componentRef.setInput('tab', options.tab);
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as Screen;
	return {
		c,
		api,
		router,
		refetch,
		repo,
		fixture,
		drafts: TestBed.inject(SecretDrafts),
		page: TestBed.inject(PageAction),
	};
}
const submit = () => ({ preventDefault: vi.fn() }) as unknown as Event;

afterEach(() => {
	TestBed.inject(SecretDrafts).clear();
	vi.useRealTimers();
});

describe('the name-list tier an environment suggests', () => {
	it('reads production, staging, this computer, development, and nothing else', () => {
		expect(tierOf('Production', false)).toBe('production');
		expect(tierOf('staging-2', false)).toBe('staging');
		expect(tierOf('box', true)).toBe('local');
		expect(tierOf('local-2', false)).toBe('local');
		expect(tierOf('dev', false)).toBe('development');
		expect(tierOf('preview', false)).toBeNull();
	});
});

describe('Run › Secrets: an environment with an Infisical place', () => {
	it('reads the names in the place, per folder, and only those that need the owner on the problem tab', async () => {
		const { c, api } = make('staging');
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(api.secrets).toHaveBeenCalledWith(
			{ projectId: 'proj_1', repositoryId: 'shop', environment: 'staging' },
			false,
		);
		expect(c.envLabel()).toBe('STAGING');
		expect(c.onServer()).toBe(true);
		expect(c.placeLabel()).toBe('saha-textile-staging · staging');
		expect(c.shown()).toHaveLength(2);
		expect(c.problems()).toBe(1);
		expect(c.tierIcon()).toBeTruthy();
		expect(c.stateOfRow({ state: 'set' })).toEqual({ cls: 'ok', word: 'set' });
		expect(c.stateOfRow({ state: 'empty', optional: true }).word).toBe('empty · may stay');
		expect(c.stateOfRow({ state: 'empty', optional: false }).cls).toBe('amber');
		expect(c.stateOfRow({ state: 'missing', optional: true }).word).toBe('not added · may stay');
		expect(c.stateOfRow({ state: 'missing', optional: false }).cls).toBe('red');
		expect(c.stateOfRow({ state: 'unread' }).word).toBe('not read');
		expect(c.folderIcon('deployment')).toBe('tabler/rocket');
		expect(c.folderIcon('elsewhere')).toBe('tabler/folder');
		expect(c.readAt('2026-11-20T10:00:00Z')).toContain('2026');
		c.fresh();
		await vi.waitFor(() => expect(api.secrets).toHaveBeenCalledTimes(2));
	});

	it('keeps only the rows that need the owner on the problem tab, and a folder the view names in the label', async () => {
		const { c } = make('staging', { tab: 'problem' });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(c.shown()).toEqual([{ folder: 'api', rows: [{ name: 'C', state: 'missing', optional: false }] }]);
		const before = make('local', { view: { ...VIEW, project: undefined, environment: undefined, folder: '/api' } });
		expect(before.c.placeLabel()).toBe('saha-textile-local · dev');
		await vi.waitFor(() => expect(before.c.view.data()).toBeTruthy());
		expect(before.c.placeLabel()).toBe('saha-textile-local · dev · /api');
	});

	it('keeps drafts per tier, groups them by folder, and saves them once the name and PIN are typed', async () => {
		const { c, api, drafts } = make('staging');
		expect(c.draftOf('api', 'C')).toBe('');
		expect(c.isOpen('api', 'C')).toBe(false);
		c.edit('api', 'C');
		c.type('api', 'C', 'x');
		c.undo('api', 'C');
		c.discardAll();
		expect(drafts.count()).toBe(0);
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		c.edit('api', 'C');
		expect(c.isOpen('api', 'C')).toBe(true);
		c.type('api', 'C', 'secret-1');
		c.type('api', 'A', 'secret-2');
		c.type('shop', 'D', 'secret-3');
		expect(c.draftOf('api', 'C')).toBe('secret-1');
		expect(c.groups()).toEqual([
			{ folder: 'api', names: ['A', 'C'] },
			{ folder: 'shop', names: ['D'] },
		]);
		c.undo('shop', 'D');
		c.type('shop', 'D', 'secret-3');
		const leave = submit();
		c.unsaved(leave);
		expect(leave.preventDefault).toHaveBeenCalled();
		c.openSave();
		expect(c.saving()).toBe(true);
		expect(c.ready()).toBe(false);
		await c.save(submit());
		expect(api.saveSecrets).not.toHaveBeenCalled();
		c.confirmName.set(' Staging ');
		c.pin.set('123456');
		expect(c.ready()).toBe(true);
		await c.save(submit());
		expect(api.saveSecrets).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: 'proj_1', confirmName: ' Staging ', changes: expect.any(Array) }),
		);
		expect(c.results()).toHaveLength(2);
		expect(c.groups()).toEqual([{ folder: 'shop', names: ['D'] }]);
		expect(c.saving()).toBe(false);
		api.saveSecrets.mockRejectedValueOnce(new Error('PIN refused'));
		await c.save(submit());
		expect(c.message()).toBe('PIN refused');
		c.closeSave();
		c.discardAll();
		const stay = submit();
		c.unsaved(stay);
		expect(stay.preventDefault).not.toHaveBeenCalled();
	});

	it('needs no typed name on this computer, and sends empty ids when there are none', async () => {
		const { c, api } = make('local', { ids: false });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(api.secrets).toHaveBeenCalledWith({ projectId: '', repositoryId: '', environment: 'local' }, false);
		c.type('api', 'C', 'v');
		c.pin.set('123456');
		expect(c.ready()).toBe(true);
		c.busy.set(true);
		expect(c.ready()).toBe(false);
		c.busy.set(false);
		await c.save(submit());
		expect(api.saveSecrets).toHaveBeenCalledWith(expect.objectContaining({ projectId: '', repositoryId: '' }));
		await c.useFill();
		expect(api.updateRepository).not.toHaveBeenCalled();
	});
});

describe('Run › Secrets: environments without a readable place', () => {
	it('says a manager is read later, a place cannot be read, or there is none', () => {
		const later = make('qa');
		expect(later.c.later()).toMatchObject({ vendor: 'vault' });
		expect(later.c.place()).toBeNull();
		expect(later.c.placeLabel()).toBe('');
		const unplaced = make('development');
		expect(unplaced.c.unplaced()).toMatchObject({ text: 'not a place' });
		const none = make('production', { repo: null });
		expect(none.c.place()).toBeNull();
		expect(none.c.envLabel()).toBe('production');
		expect(none.c.fill()).toEqual([]);
		expect(none.c.waiting()).toEqual([]);
	});

	it('offers to fill in the places the name list knows, only for its own repository, and fills them in', async () => {
		const { c, api, refetch } = make('production');
		await vi.waitFor(() => expect(c.fill().length).toBeGreaterThan(0));
		expect(c.fill()).toEqual([
			{ name: 'production', label: 'PRODUCTION', place: 'saha-textile-production · prod' },
			{ name: 'development', label: 'DEVELOPMENT', place: 'saha-textile-development · dev' },
		]);
		expect(c.fillsThis()).toBe(true);
		c.filling.set(true);
		await c.useFill();
		expect(api.updateRepository).not.toHaveBeenCalled();
		c.filling.set(false);
		await c.useFill();
		const sent = api.updateRepository.mock.calls[0]?.[1] as unknown as Repository;
		expect(sent.secrets.map((x) => x.id)).toEqual(['inf', 'vault']);
		expect(sent.environments.find((e) => e.name === 'production')).toMatchObject({
			secretsId: 'inf',
			secretsPath: 'saha-textile-production · prod',
		});
		expect(refetch).toHaveBeenCalledOnce();
		api.updateRepository.mockRejectedValueOnce(new Error('Stale project'));
		await c.useFill();
		expect(c.fillError()).toBe('Stale project');
		expect(refetch).toHaveBeenCalledTimes(2);
	});

	it('on the console’s server, fills in the places only with the device check (owner msg 66)', async () => {
		const noInfisical = {
			...REPO,
			environments: [env('production', { cloudId: 'do' })],
			secrets: [{ id: 'infisical', vendor: 'vault', address: 'https://v.example.com', keyIds: [] }],
		} as unknown as Repository;
		const { c, api } = make('production', { repo: noInfisical });
		await vi.waitFor(() => expect(c.fill().length).toBe(1));
		const check = vi.spyOn(TestBed.inject(SettingsCheck), 'check').mockResolvedValueOnce(null);
		await c.useFill();
		expect(api.updateRepository).not.toHaveBeenCalled();
		check.mockResolvedValueOnce({ pin: '135790' });
		await c.useFill();
		expect(api.updateRepository).toHaveBeenCalledWith(expect.any(String), expect.anything(), noInfisical, {
			pin: '135790',
		});
	});

	it('adds an Infisical slot with a free id when the repository has none', async () => {
		const noInfisical = {
			...REPO,
			environments: [env('production', { cloudId: 'do' })],
			secrets: [{ id: 'infisical', vendor: 'vault', address: 'https://v.example.com', keyIds: [] }],
		} as unknown as Repository;
		const { c, api } = make('production', { repo: noInfisical });
		await vi.waitFor(() => expect(c.fill().length).toBe(1));
		await c.useFill();
		const sent = api.updateRepository.mock.calls[0]?.[1] as unknown as Repository;
		expect(sent.secrets.map((x) => x.id)).toEqual(['infisical', 'infisical-2']);
	});

	it('offers nothing when the name list belongs to another repository or names none', async () => {
		const elsewhere = make('production', { places: { repository: 'own/other', places: [] } });
		await vi.waitFor(() => expect(elsewhere.c.places.data()).toBeTruthy());
		expect(elsewhere.c.fill()).toEqual([]);
		const unnamed = make('production', { places: { repository: null, places: [] } });
		await vi.waitFor(() => expect(unnamed.c.places.data()).toBeTruthy());
		expect(unnamed.c.fill()).toEqual([]);
		expect(elsewhere.c.fillsThis()).toBe(false);
	});

	it('opens the repository settings, and copies a name with the clipboard or the copy command', async () => {
		const { c, router } = make('production');
		c.openSettings();
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'settings'], {
			queryParams: { tab: 'repositories', repo: 'shop' },
		});
		vi.useFakeTimers();
		const writeText = vi.fn(async () => undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		c.copy('production');
		await vi.advanceTimersByTimeAsync(0);
		expect(c.copied()).toBe(true);
		await vi.advanceTimersByTimeAsync(1500);
		expect(c.copied()).toBe(false);
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		const exec = vi.fn(() => true);
		Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
		c.copy('production');
		expect(exec).toHaveBeenCalledWith('copy');
		expect(c.copied()).toBe(true);
		exec.mockReturnValueOnce(false);
		await vi.advanceTimersByTimeAsync(1500);
		c.copy('production');
		expect(c.copied()).toBe(false);
	});
});

type Card = Extract<KitBlock, { k: 'card' }>;
type Banner = Extract<KitBlock, { k: 'banner' }>;
type Table = Extract<NonNullable<Card['items']>[number], { k: 'table' }>;
const card = (b: KitBlock | undefined) => b as Card;
const banner = (b: KitBlock | undefined) => b as Banner;
const tableOf = (blocks: KitBlock[]) => card(blocks[0]).items?.[0] as Table;
const texts = (blocks: KitBlock[]) => blocks.map((b) => banner(b).t);
const row = (name: string, state: string, more: object = {}) => ({
	name,
	state,
	optional: false,
	expected: true,
	devOnly: false,
	writable: true,
	...more,
});
const KIT_VIEW = {
	...VIEW,
	errors: [{ folder: 'backup', message: 'Access denied.' }],
	folders: [
		{
			folder: 'api',
			rows: [
				row('A', 'set'),
				row('B', 'empty', { optional: true, devOnly: true }),
				row('C', 'missing', { expected: false }),
				row('E', 'empty'),
				row('F', 'unread', { writable: false }),
			],
		},
		{ folder: 'deployment', rows: [row('G', 'missing', { optional: true })] },
	],
};

describe('Run › Secrets drawn in the kit: an Infisical place', () => {
	it('heads the place with its notes and Read again, and says when it is still reading', async () => {
		const { c, api } = make('staging', { view: KIT_VIEW });
		const reading = card(c.head()[0]);
		expect(reading.title).toBe('Infisical · saha-textile-staging · staging · /api');
		expect(reading.items).toHaveLength(1);
		expect(reading.buttons?.[0]).toMatchObject({ t: 'Reading Infisical…', disabled: true });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		await vi.waitFor(() => expect(card(c.head()[0]).buttons?.[0]?.t).toBe('Read again'));
		const head = card(c.head()[0]);
		expect(head.title).toBe('Infisical · saha-textile-staging · staging');
		expect(head.icon).toBe(c.tierIcon());
		expect((head.items?.[1] as { t: string }).t).toContain('docker/infisical/variable-names.json');
		head.buttons?.[0]?.run();
		await vi.waitFor(() => expect(api.secrets).toHaveBeenCalledTimes(2));
	});

	it('says a place outside the name list is read only, row by row', async () => {
		const { c } = make('staging', { view: { ...KIT_VIEW, tier: null }, tab: 'problem' });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect((card(c.head()[0]).items?.[1] as { t: string }).t).toContain(
			'Read only: saha-textile-staging · staging',
		);
		expect(texts(c.notes()).at(-1)).toBe(
			'3 names are empty in saha-textile-staging. This place is read only here, so add their values in Infisical.',
		);
		const cells = tableOf(c.sections()[0]?.blocks ?? []).rows.map((r) => r.cells.slice(2).map((x) => x.t));
		expect(cells).toEqual([
			['', 'read only'],
			['', 'read only'],
			['', 'read only'],
		]);
	});

	it('names the folders that could not be read, and the problem tab’s count', async () => {
		const { c } = make('staging', { view: KIT_VIEW, tab: 'problem' });
		expect([c.notes(), c.shown(), c.problems()]).toEqual([[], [], 0]);
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(c.notes().map((b) => banner(b).tone)).toEqual(['r', 'r']);
		expect(texts(c.notes())).toEqual([
			'/backup could not be read. Access denied. If the login has expired, run infisical login in a terminal, then Read again.',
			'3 names need a value in saha-textile-staging. Type each new value in its row and Save; a missing value stops this environment’s release.',
		]);
		const one = make('staging', {
			view: { ...KIT_VIEW, errors: [], folders: [{ folder: 'api', rows: [row('C', 'missing')] }] },
			tab: 'problem',
		});
		await vi.waitFor(() => expect(one.c.view.data()).toBeTruthy());
		expect(texts(one.c.notes())[0]).toMatch(/^1 name need a value/);
		const readOnly = make('staging', {
			view: { ...KIT_VIEW, tier: null, errors: [], folders: [{ folder: 'api', rows: [row('C', 'missing')] }] },
			tab: 'problem',
		});
		await vi.waitFor(() => expect(readOnly.c.view.data()).toBeTruthy());
		expect(texts(readOnly.c.notes())[0]).toMatch(/^1 name is empty/);
		const none = make('staging', { view: { ...KIT_VIEW, errors: [], folders: [] }, tab: 'problem' });
		await vi.waitFor(() => expect(none.c.view.data()).toBeTruthy());
		expect(none.c.notes()).toEqual([
			{ k: 'banner', tone: 'g', t: 'Every expected name has a value in saha-textile-staging.' },
		]);
	});

	it('says Infisical did not answer', async () => {
		const { c } = make('staging', {
			secrets: async () => {
				throw new Error('Helper down.');
			},
		});
		await vi.waitFor(() => expect(c.notes()).toHaveLength(1));
		expect(texts(c.notes())[0]).toBe(
			'Infisical could not be read. Helper down. Check that the Mac helper answers (Watch › Health) and that infisical login is current.',
		);
	});

	it('draws a card per folder: each name’s state as a chip, its tags, and its New value or Undo', async () => {
		const { c } = make('staging', { view: KIT_VIEW });
		expect(c.sections()).toEqual([]);
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(texts(c.notes())).toEqual([
			'/backup could not be read. Access denied. If the login has expired, run infisical login in a terminal, then Read again.',
		]);
		const [api, deployment] = c.sections();
		expect(card(api?.blocks[0]).title).toBe('/api · 5 names');
		expect(card(deployment?.blocks[0]).title).toBe('/deployment · 1 name');
		expect(card(deployment?.blocks[0]).icon).toBe('tabler/rocket');
		const t = tableOf(api?.blocks ?? []);
		expect(t.head).toEqual(['Name (values never shown)', 'In saha-textile-staging · staging', 'Note', '']);
		expect(t.open).toBeUndefined();
		expect(t.rows.map((r) => [r.cells[1]?.t, r.cells[1]?.pill, r.cells[2]?.t, r.cells[3]?.t])).toEqual([
			['set', 'g', '', 'New value'],
			['empty · may stay', 'm', 'dev only', 'New value'],
			['missing', 'r', 'not in the name list', 'New value'],
			['empty', 'a', '', 'New value'],
			['not read', 'm', '', 'not editable'],
		]);
		t.rows[2]?.cells[3]?.act?.();
		expect(c.sections()[0]?.open).toEqual(['C']);
		c.type('api', 'C', 'new-value');
		const open = tableOf(c.sections()[0]?.blocks ?? []).rows[2] as KitRow;
		expect(open.sel).toBe(true);
		expect(open.cells[1]).toEqual({ t: 'draft', pill: 'a' });
		expect(open.cells[3]?.t).toBe('Undo');
		open.cells[3]?.act?.();
		expect(c.sections()[0]?.open).toEqual([]);
		expect(c.draftOf('api', 'C')).toBe('');
	});

	it('opens a writable name with a tap on the phone, and leaves the others closed', async () => {
		const { c } = make('staging', { view: KIT_VIEW, phone: true });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		const t = tableOf(c.sections()[0]?.blocks ?? []);
		expect(t.rows.map((r) => r.cells.slice(2).map((x) => x.t))).toEqual([
			[''],
			['dev only'],
			['not in the name list'],
			[''],
			['not editable'],
		]);
		t.open?.(t.rows[4] as KitRow);
		expect(c.isOpen('api', 'F')).toBe(false);
		t.open?.(t.rows[0] as KitRow);
		expect(c.isOpen('api', 'A')).toBe(true);
	});

	it('puts Save by the title once drafts wait, and reports each folder’s save', async () => {
		const { c, page, fixture } = make('staging', { view: KIT_VIEW });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		fixture.detectChanges();
		expect(page.actions()).toEqual([]);
		c.type('api', 'C', 'one');
		expect(c.waitingWords()).toBe('1 change');
		fixture.detectChanges();
		expect(page.actions()[0]).toMatchObject({ t: 'Save 1 change', primary: true });
		page.actions()[0]?.run();
		expect(c.saving()).toBe(true);
		c.type('shop', 'D', 'two');
		expect(c.waitingWords()).toBe('2 changes');
		c.confirmName.set('staging');
		c.pin.set('123456');
		await c.save(submit());
		expect(c.head().slice(1)).toEqual([
			{ k: 'banner', tone: 'g', t: '/api: 2 saved (A, C). The list has been read again.' },
			{
				k: 'banner',
				tone: 'r',
				t: '/shop: not saved. Login expired. Its drafts are still here; if the login has expired, run infisical login, then Save again.',
			},
		]);
	});

	it('says a folder was not saved even when Infisical gave no reason', async () => {
		const { c, api } = make('local');
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		api.saveSecrets.mockResolvedValueOnce({
			results: [{ folder: 'api', names: ['C'], saved: false, error: null }],
		});
		c.type('api', 'C', 'v');
		c.pin.set('123456');
		await c.save(submit());
		expect(banner(c.head()[1]).t).toBe(
			'/api: not saved.  Its drafts are still here; if the login has expired, run infisical login, then Save again.',
		);
	});
});

describe('Run › Secrets drawn in the kit: no Infisical place', () => {
	it('says another manager is read later, with its place or without', () => {
		const { c, router } = make('qa');
		expect(c.elsewhere()).toEqual([
			{
				k: 'banner',
				tone: 'c',
				t: 'QA reads HashiCorp Vault or OpenBao. Its Secrets screen comes later; today this screen reads Infisical Cloud. Its place there: kv/qa',
				act: expect.objectContaining({ t: 'Repository settings ›' }),
			},
		]);
		banner(c.elsewhere()[0]).act?.run();
		expect(router.navigate).toHaveBeenCalled();
		const bare = make('qa', {
			repo: {
				...REPO,
				environments: [env('qa', { secretsId: 'vault', secretsPath: '' })],
			} as unknown as Repository,
		});
		expect(banner(bare.c.elsewhere()[0]).t).toBe(
			'QA reads HashiCorp Vault or OpenBao. Its Secrets screen comes later; today this screen reads Infisical Cloud.',
		);
	});

	it('says Infisical is read without a place, with what was typed or with nothing', () => {
		const typed = make('development');
		expect(banner(typed.c.elsewhere()[0])).toMatchObject({ tone: 'a' });
		expect(banner(typed.c.elsewhere()[0]).t).toBe(
			'DEVELOPMENT reads Infisical Cloud but does not say where. “not a place” is not a place. Type the place as project/environment for the whole environment, or project/environment/folder for one folder. For example: client-shop-dev/dev',
		);
		const empty = make('box', {
			repo: {
				...REPO,
				environments: [env('box', { cloudId: 'do', secretsId: 'inf', secretsPath: '' })],
			} as unknown as Repository,
		});
		expect(banner(empty.c.elsewhere()[0]).t).toMatch(
			/^BOX reads Infisical Cloud but does not say where\. Type the place/,
		);
	});

	it('says an environment reads no manager, offers the name list’s places, and fills them in', async () => {
		const { c, api } = make('production');
		expect(banner(c.elsewhere()[0]).t).toBe(
			'PRODUCTION reads no secrets manager. Its apps read env files written by hand, outside the console, so there is nothing to read here. Choose where it reads its secrets to see its names.',
		);
		await vi.waitFor(() => expect(c.elsewhere()).toHaveLength(2));
		const fill = banner(c.elsewhere()[1]);
		expect(fill.t).toBe(
			'This repository’s name list knows where its environments read their secrets in Infisical Cloud PRODUCTION → saha-textile-production · prod DEVELOPMENT → saha-textile-development · dev',
		);
		expect(fill.act).toMatchObject({ t: 'Use these', disabled: false });
		c.filling.set(true);
		expect(banner(c.elsewhere()[1]).act).toMatchObject({ t: 'Saving…', disabled: true });
		c.filling.set(false);
		api.updateRepository.mockRejectedValueOnce(new Error('Stale project'));
		fill.act?.run();
		await vi.waitFor(() => expect(c.elsewhere().at(-1)).toEqual({ k: 'banner', tone: 'r', t: 'Stale project' }));
	});
});
