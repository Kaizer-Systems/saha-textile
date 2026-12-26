import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { Connections, keyPill } from './connections';
import { ConsoleApi } from '../data/console-api';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { SettingsCheck } from '../shared/setting-check';

import type { KitBlock } from '../kit/blocks';
import type { KeyRef, Project } from '@saha-textile/release-console-contracts';

/** The page's members these tests use (protected on the component). */
interface Page {
	kind: WritableSignal<string>;
	picked: WritableSignal<Set<string>>;
	expires: WritableSignal<string[]>;
	today: () => string | null;
	busy: () => boolean;
	message: () => string;
	formMessage: () => string;
	kindVendor: () => string;
	nextId: () => string;
	slotChoices: () => Array<{ id: string; label: string }>;
	cloudRows: () => Array<{ keys: string; pill: { text: string } }>;
	edgeRows: () => Array<{ zones: string; pill: { text: string } }>;
	secretsRows: () => Array<{ vendor: string; runs: string; envs: string }>;
	keyById(id: string | null): KeyRef | undefined;
	pillOf(ref: KeyRef | undefined): { text: string };
	choose(k: string): void;
	toggle(id: string): void;
	save(e: Event): Promise<void>;
	check(keyId: string): Promise<void>;
	remove(k: KeyRef): Promise<void>;
	blocks: () => KitBlock[];
	source: { data: () => unknown; isError: () => boolean };
	keyOpen: WritableSignal<string | null>;
	opened: () => KeyRef | undefined;
}
type Card = Extract<KitBlock, { k: 'card' }>;
type Table = Extract<NonNullable<Card['items']>[number], { k: 'table' }>;

const key = (id: string, state: KeyRef['state'], over: Partial<KeyRef> = {}): KeyRef => ({
	id,
	kind: 'do-read',
	label: `Key ${id}`,
	envNames: [],
	account: '',
	rights: [],
	expiresAt: '2026-12-01T00:00:00.000Z',
	checkedAt: null,
	state,
	note: '',
	target: '',
	...over,
});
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
const PROJECT = {
	id: 'proj_1',
	name: 'Saha Textile',
	keys: [key('do-read', 'failed'), key('do-read-2', 'verified'), key('cf-read', 'expired')],
	repositories: [
		{
			id: 'shop',
			name: 'shop',
			sourceCode: { vendor: 'github', repository: 'own/shop', keyId: null },
			environments: [
				env('local', { secretsId: 'inf', secretsPath: 'p/dev' }),
				env('staging', { secretsId: 'inf' }),
			],
			cloud: [
				{ id: 'do', vendor: 'digitalocean', account: '', keyIds: ['do-read', 'do-read-2', 'gone'] },
				{ id: 'aws', vendor: 'aws', account: '', keyIds: [] },
			],
			edge: [
				{ id: 'cf', vendor: 'cloudflare', account: '', zones: ['example.com'], keyIds: ['cf-read'] },
				{ id: 'cf2', vendor: 'cloudflare', account: '', zones: [], keyIds: [] },
				{ id: 'fastly', vendor: 'fastly', account: '', zones: [], keyIds: [] },
			],
			secrets: [
				{ id: 'inf', vendor: 'infisical', address: '', keyIds: [] },
				{ id: 'gh', vendor: 'github-secrets', address: '', keyIds: [] },
				{ id: 'files', vendor: 'server-files', address: '', keyIds: [] },
				{ id: 'vault', vendor: 'vault', address: 'https://vault.example.com', keyIds: [] },
			],
			menus: [],
		},
		{
			id: 'docs',
			name: 'docs',
			sourceCode: { vendor: 'gitlab', repository: 'own/docs', keyId: null },
			environments: [env('local')],
			cloud: [],
			edge: [],
			secrets: [],
			menus: [],
		},
	],
} as unknown as Project;

const FILE = {
	folder: 'f',
	present: true,
	file: 'console.env',
	readAt: null,
	names: [],
	missing: [],
	optionalBlank: [],
};

function make(source: unknown = FILE, phone = false) {
	const api = {
		keySource: vi.fn(async () => source),
		consoleMode: vi.fn(async () => ({ mode: 'mac', today: '2026-12-26' })),
		linkKey: vi.fn(async (_projectId: string, _body: unknown) =>
			key('new', 'verified', { label: 'New key', note: 'all good' }),
		),
		setSlotKeys: vi.fn(async (_projectId: string, _body: unknown) => undefined),
		checkKey: vi.fn(async () => key('do-read', 'expiring', { label: 'DO read', note: '' })),
		removeKey: vi.fn(async () => undefined),
	};
	const confirm = { ask: vi.fn(async () => true) };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConfirmDialog, useValue: confirm },
			PageAction,
		],
	});
	TestBed.overrideComponent(Connections, { set: { imports: [], template: '' } });
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(Connections);
	fixture.componentRef.setInput('project', PROJECT);
	fixture.detectChanges();
	return {
		c: fixture.componentInstance as unknown as Page,
		api,
		confirm,
		invalidate,
		page: TestBed.inject(PageAction),
		fixture,
	};
}

/** A form with the link-a-key boxes, as the submit event hands it over. */
function form(values: Record<string, string>) {
	const element = document.createElement('form');
	for (const [name, value] of Object.entries(values)) {
		const input = document.createElement('input');
		input.name = name;
		input.value = value;
		element.append(input);
	}
	return { preventDefault: vi.fn(), target: element } as unknown as Event;
}
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe('a key’s pill', () => {
	it('words every state, and no key as not connected', () => {
		expect(keyPill(undefined).text).toBe('not connected');
		expect(keyPill(key('k', 'verified')).text).toBe('connected');
		expect(keyPill(key('k', 'expiring')).text).toBe('expires 2026-12-01');
		// The day it ends is India's: 20:00 UTC is half past one the next night there.
		const night = { ...key('k', 'expiring'), expiresAt: '2027-03-31T20:00:00Z' };
		expect(keyPill(night).text).toBe('expires 2027-04-01');
		expect(keyPill(key('k', 'expired'))).toEqual({ cls: 'red', text: 'expired' });
		expect(keyPill(key('k', 'failed')).text).toBe('check failed');
		expect(keyPill(key('k', 'unchecked')).text).toBe('unchecked');
	});
});

describe('Project settings › Connections', () => {
	it('numbers a new key after the ones the project has, and lists the slots a kind of key fits', async () => {
		const { c } = make();
		expect(c.nextId()).toBe('do-read-3');
		expect(c.kindVendor()).toBe('digitalocean');
		await settle();
		expect([...c.picked()]).toEqual(['shop:c:do']);
		c.choose('github-cli');
		await settle();
		expect(c.slotChoices().map((s) => s.id)).toEqual(['shop:sc']);
		c.choose('cf-read');
		await settle();
		expect(c.slotChoices().map((s) => s.label)).toEqual([
			'shop · Cloudflare (example.com)',
			'shop · Cloudflare (no domain)',
		]);
		c.choose('service-key');
		await settle();
		expect(c.kindVendor()).toBe('github');
		expect(c.slotChoices()).toEqual([]);
		c.toggle('x');
		expect(c.picked().has('x')).toBe(true);
		c.toggle('x');
		expect(c.picked().has('x')).toBe(false);
	});

	it('shows each slot’s keys and its best key’s state, and screens later for vendors without screens', () => {
		const { c } = make();
		const [digitalocean, aws] = c.cloudRows();
		expect(digitalocean?.keys).toBe('Key do-read · Key do-read-2 · gone');
		expect(digitalocean?.pill.text).toBe('connected');
		expect(aws).toMatchObject({ keys: '—', pill: { text: 'screens later' } });
		const [cloudflare, bare, fastly] = c.edgeRows();
		expect(cloudflare).toMatchObject({ zones: 'example.com', pill: { text: 'expired' } });
		expect(bare).toMatchObject({ zones: '—', pill: { text: 'not connected' } });
		expect(fastly?.pill.text).toBe('screens later');
		expect(c.secretsRows().map((r) => [r.vendor, r.runs, r.envs])).toEqual([
			['infisical', 'managed service', 'LOCAL (p/dev), STAGING'],
			['github-secrets', 'inside the source-code vendor', 'none yet'],
			['server-files', 'on the server', 'none yet'],
			['vault', 'https://vault.example.com', 'none yet'],
		]);
		expect(c.keyById(null)).toBeUndefined();
		expect(c.pillOf(c.keyById('do-read-2')).text).toBe('connected');
	});

	it('asks for the variable name, a proper Infisical name and a region/bucket before linking', async () => {
		const { c, api } = make();
		await c.save(form({ env0: '', env1: '' }));
		expect(c.formMessage()).toBe('Name the Infisical variable that holds this key.');
		await c.save(form({ env0: 'bad-name' }));
		expect(c.formMessage()).toContain('is not an Infisical name');
		c.choose('spaces-key');
		await c.save(form({ env0: 'SPACES_KEY', target: 'nowhere' }));
		expect(c.formMessage()).toContain('region/bucket');
		expect(api.linkKey).not.toHaveBeenCalled();
	});

	it('on the console’s server, links a key only with the device check, one for the key and its slots (msg 66)', async () => {
		const { c, api } = make();
		const check = vi.spyOn(TestBed.inject(SettingsCheck), 'check').mockResolvedValueOnce(null);
		c.choose('github-token');
		await settle();
		await c.save(form({ env0: 'GITHUB_TOKEN' }));
		expect(api.linkKey).not.toHaveBeenCalled();
		check.mockResolvedValueOnce({ pin: '135790' });
		await c.save(form({ env0: 'GITHUB_TOKEN' }));
		expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: 'Link' }));
		expect(api.linkKey).toHaveBeenCalledWith('proj_1', expect.objectContaining({ id: 'github-token' }), {
			pin: '135790',
		});
		expect(api.setSlotKeys).toHaveBeenCalledWith('proj_1', expect.anything(), { pin: '135790' });
	});

	it('links a key, sets it on the picked slots, and says how the vendor checked it', async () => {
		const { c, api, invalidate } = make();
		c.choose('github-token');
		await settle();
		await vi.waitFor(() => expect(c.today()).toBe('2026-12-26'));
		c.expires.set(['2026-12-31']);
		// A field of that name written into the page by hand is not read.
		await c.save(form({ env0: 'GITHUB_TOKEN', expires: '2020-01-01' }));
		expect(api.linkKey).toHaveBeenCalledWith(
			'proj_1',
			expect.objectContaining({
				id: 'github-token',
				envNames: ['GITHUB_TOKEN'],
				// Good through that day in India, wherever this computer is.
				expiresAt: '2026-12-31T18:29:59.000Z',
			}),
			{},
		);
		expect(api.setSlotKeys).toHaveBeenCalledWith(
			'proj_1',
			expect.objectContaining({ slot: 'source-code', keyIds: ['github-token'] }),
			{},
		);
		expect(c.formMessage()).toBe('New key: connected · all good');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] });
		c.choose('do-change');
		await settle();
		api.linkKey.mockResolvedValueOnce(key('do-change', 'unchecked', { label: 'DO change' }));
		await c.save(form({ env0: 'DO_TOKEN' }));
		expect(api.setSlotKeys).toHaveBeenLastCalledWith(
			'proj_1',
			expect.objectContaining({ slot: 'cloud', keyIds: ['do-read', 'do-read-2', 'gone', 'do-change'] }),
			{},
		);
		expect(c.formMessage()).toBe('DO change: unchecked');
		c.choose('github-cli');
		await settle();
		api.linkKey.mockRejectedValueOnce(new Error('Not in Infisical'));
		await c.save(form({}));
		// The GitHub CLI's sign-in is not a kept key: no last day goes with it.
		expect(api.linkKey).toHaveBeenLastCalledWith('proj_1', expect.objectContaining({ expiresAt: null }), {});
		expect(c.formMessage()).toBe('Not in Infisical');
		expect(c.busy()).toBe(false);
	});

	it('checks a key again and unlinks one after asking, saying when either fails', async () => {
		const { c, api, confirm } = make();
		await c.check('do-read');
		expect(c.message()).toBe('DO read: expires 2026-12-01');
		api.checkKey.mockResolvedValueOnce(key('do-read', 'failed', { label: 'DO read', note: 'token revoked' }));
		await c.check('do-read');
		expect(c.message()).toBe('DO read: check failed · token revoked');
		api.checkKey.mockRejectedValueOnce(new Error('offline'));
		await c.check('do-read');
		expect(c.message()).toBe('offline');
		const ref = PROJECT.keys[0] as KeyRef;
		confirm.ask.mockResolvedValueOnce(false);
		await c.remove(ref);
		expect(api.removeKey).not.toHaveBeenCalled();
		await c.remove(ref);
		expect(c.message()).toBe('Key do-read unlinked; it stays in Infisical.');
		api.removeKey.mockRejectedValueOnce(new Error('in use'));
		await c.remove(ref);
		expect(c.message()).toBe('in use');
	});

	it('draws the approved frame’s cards: source code, clouds, edges, secrets, the key file and the keys', async () => {
		const file = {
			folder: 'saha-textile-local · dev · /release-console',
			present: true,
			file: '/env/console.env',
			readAt: '2026-12-02T00:05:00.000Z',
			names: ['CONSOLE_GITHUB_TOKEN'],
			missing: [],
			optionalBlank: ['CONSOLE_DO_READ_TOKEN'],
		};
		const { c } = make(file);
		const cards = () => c.blocks() as Card[];
		expect(cards().map((b) => b.title)).toEqual([
			'Source code · one vendor per repository',
			'Cloud platforms · per repository',
			'Edge, DNS and security',
			'Secrets managers · per repository',
			'Key file · from Infisical, written with your login',
			'Keys in Saha Textile · values only in Infisical',
		]);
		expect(cards()[4]?.items).toEqual([{ k: 'note', t: "Reading the console's key file…" }]);
		await vi.waitFor(() => expect(c.source.data()).toEqual(file));
		expect((cards()[4]?.items?.[0] as { pairs: string[][] }).pairs).toEqual([
			['Infisical folder', file.folder],
			['Key file', '/env/console.env'],
			['Written', expect.any(String)],
			['Names with a value', 'CONSOLE_GITHUB_TOKEN'],
			['Not in Infisical yet', 'none'],
			['Optional, blank', 'CONSOLE_DO_READ_TOKEN'],
		]);
		const table = (i: number) => cards()[i]?.items?.[0] as Table;
		expect(table(0).rows.map((r) => r.cells.map((x) => x.t))).toEqual([
			['shop', 'GitHub · own/shop', '—', 'not connected'],
			['docs', 'GitLab · own/docs', '—', 'screens later'],
		]);
		expect(table(1).rows.map((r) => r.cells[3])).toEqual([
			{ t: 'connected', pill: 'g' },
			{ t: 'screens later', pill: 'a' },
		]);
		expect(table(2).rows.map((r) => r.cells[2]?.t)).toEqual(['example.com', '—', '—']);
		expect(table(3).rows.map((r) => r.cells[4])).toEqual([
			{ t: 'Run › Secrets · your login', pill: 'c' },
			{ t: 'screens later', pill: 'a' },
			{ t: 'screens later', pill: 'a' },
			{ t: 'screens later', pill: 'a' },
		]);
		const keys = table(5);
		expect(keys.rows[0]?.cells.map((x) => x.t)).toEqual([
			'Key do-read kept by the GitHub CLI',
			'—',
			'—',
			'2026-12-01',
			'—',
			'check failed',
			'Check',
			'Unlink',
		]);
		// Desktop rows have their own buttons; the phone's row opens them.
		expect(keys.open).toBeUndefined();
	});

	it('names a key’s account and Infisical names, its note in its state, and a missing key file', async () => {
		const linked = {
			...PROJECT,
			keys: [
				key('gh', 'verified', {
					envNames: ['GH_TOKEN'],
					account: 'kaizer03',
					rights: ['repo'],
					note: 'Opens own/shop',
				}),
			],
			repositories: [
				{ ...PROJECT.repositories[0], sourceCode: { vendor: 'github', repository: 'own/shop', keyId: 'gh' } },
			],
		} as unknown as Project;
		const { c, fixture } = make({
			folder: 'f',
			present: false,
			file: '',
			readAt: null,
			names: [],
			missing: ['A'],
			optionalBlank: [],
		});
		fixture.componentRef.setInput('project', linked);
		await vi.waitFor(() => expect(c.source.data()).toBeTruthy());
		const cards = c.blocks() as Card[];
		expect((cards[0]?.items?.[0] as Table).rows[0]?.cells.slice(1)).toEqual([
			{ t: 'GitHub · own/shop · kaizer03' },
			{ t: 'Key gh' },
			{ t: 'connected', pill: 'g' },
		]);
		expect((cards[4]?.items?.[0] as { pairs: string[][] }).pairs.slice(1, 5)).toEqual([
			['Key file', 'not written yet'],
			['Written', '—'],
			['Names with a value', 'none'],
			['Not in Infisical yet', 'A'],
		]);
		expect((cards[5]?.items?.[0] as Table).rows[0]?.cells.slice(0, 3).map((x) => x.t)).toEqual([
			'Key gh GH_TOKEN',
			'kaizer03',
			'repo',
		]);
		expect((cards[5]?.items?.[0] as Table).rows[0]?.cells[5]).toEqual({ t: 'connected Opens own/shop', pill: 'g' });
		const down = make(Promise.reject(new Error('offline')));
		await vi.waitFor(() => expect(down.c.source.isError()).toBe(true));
		expect((down.c.blocks()[4] as Card).items).toEqual([{ k: 'note', t: 'The console API is not answering.' }]);
	});

	it('checks and unlinks from a key’s row, once at a time, and says the result under the keys', async () => {
		const { c, api } = make();
		const keys = () => (c.blocks()[5] as Card).items?.[0] as Table;
		keys().rows[0]?.cells[6]?.act?.();
		keys().rows[0]?.cells[7]?.act?.();
		await vi.waitFor(() => expect(c.busy()).toBe(false));
		expect(api.checkKey).toHaveBeenCalledTimes(1);
		expect(api.removeKey).not.toHaveBeenCalled();
		expect((c.blocks()[5] as Card).items?.[1]).toEqual({ k: 'note', t: 'DO read: expires 2026-12-01' });
		keys().rows[1]?.cells[7]?.act?.();
		await vi.waitFor(() => expect(api.removeKey).toHaveBeenCalledWith('proj_1', 'do-read-2', {}));
	});

	it('opens a key’s Check and Unlink from its row on the phone', () => {
		const { c } = make(FILE, true);
		const keys = (c.blocks()[5] as Card).items?.[0] as Table;
		expect(c.opened()).toBeUndefined();
		keys.open?.(keys.rows[2] as never);
		expect(c.keyOpen()).toBe('cf-read');
		expect(c.opened()?.label).toBe('Key cf-read');
	});

	it('puts Link and check by the title, sending the form below when it is drawn', () => {
		const { page, c } = make();
		const [link] = page.actions();
		expect(link).toMatchObject({ t: 'Link and check', primary: true, disabled: false });
		expect(() => link?.run()).not.toThrow();
		expect(c.busy()).toBe(false);
	});

	it('checks or unlinks nothing while a check is still running', async () => {
		const { c, api, confirm } = make();
		const checking = c.check('do-read');
		await c.check('do-read-2');
		expect(api.checkKey).toHaveBeenCalledTimes(1);
		await c.remove(PROJECT.keys[1] as KeyRef);
		expect(confirm.ask).not.toHaveBeenCalled();
		expect(api.removeKey).not.toHaveBeenCalled();
		await checking;
	});
});
