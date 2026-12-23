import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DoCreateScreen } from './do-create';
import { MAC_ONLY_FORMS, ProductFormPart } from './product-parts';
import { RotateScreen } from './rotate-screen';
import { SecretNames, nameChips } from './secret-names';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';
import { Connections } from '../pages/connections';

import type { TitleButton } from './screen-page';
import type { CloudWait } from '../shared/cloud-wait';
import type { ConsoleMode, ProductForm, SecretsView } from '@saha-textile/release-console-contracts';

/**
 * Round 7 December, part E: on the console's server each screen reads the console's mode before anything is pressed,
 * and marks what only the Mac can do. Part A in a product form: its dialog waits. G-12: the names as chips.
 */

const MODE = (mode: 'mac' | 'server'): ConsoleMode => ({
	mode,
	helper: mode === 'mac',
	infisical: false,
	infisicalWrites: false,
	access: mode === 'server',
	fleetFromServer: false,
});
const CTX = {
	projectId: () => 'proj_1',
	repoId: () => 'shop',
	repo: () => ({
		cloud: [{ vendor: 'digitalocean', id: 'do1' }],
		environments: [{ name: 'staging', label: 'Staging', cloudId: 'do1', domains: [] }],
	}),
	project: () => ({ name: 'Saha Textile', sshEmails: [] }),
	environments: () => [{ name: 'staging', label: 'Staging', cloudId: 'do1' }],
};
function setUp(mode: 'mac' | 'server', more: Record<string, unknown> = {}, ids = true) {
	const api = {
		consoleMode: vi.fn(async () => MODE(mode)),
		cloudChange: vi.fn(async () => ({ applies: false })),
		...more,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{
				provide: ConsoleContext,
				useValue: ids ? CTX : { ...CTX, projectId: () => null, repoId: () => null },
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
		],
	});
	return api;
}
const settle = (check: () => void) =>
	vi.waitFor(() => {
		TestBed.tick();
		check();
	});

afterEach(() => vi.unstubAllGlobals());

const WRITE: ProductForm = {
	key: 'write',
	title: 'Write a secret into a GitHub environment',
	submit: 'Write secret',
	fields: [
		{
			key: 'value',
			label: 'Value',
			type: 'secret',
			options: [],
			value: null,
			help: '',
			required: true,
			min: null,
			max: null,
			readOnly: false,
		},
		{
			key: 'env',
			label: 'Environment',
			type: 'text',
			options: [],
			value: 'staging',
			help: '',
			required: false,
			min: null,
			max: null,
			readOnly: false,
		},
	],
	cost: null,
	notes: [],
	confirmName: null,
	danger: false,
	blocked: null,
};
interface FormMembers {
	macOnly: () => { line: string; phone: string } | null;
	wait: CloudWait;
	confirming: { set(v: boolean): void };
}

describe('a product form on the console’s server (E-D1, E-P1, A-D1)', () => {
	function form(mode: 'mac' | 'server', screen: string, f: ProductForm, ids = true) {
		const api = setUp(mode, {}, ids);
		TestBed.overrideComponent(ProductFormPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductFormPart);
		fixture.componentRef.setInput('screen', screen);
		fixture.componentRef.setInput('form', f);
		fixture.componentRef.setInput('id', 'rec-1');
		fixture.detectChanges();
		return { c: fixture.componentInstance as unknown as FormMembers, api, page: TestBed.inject(PageAction) };
	}

	it('marks Write a secret On the Mac only: the chip before the dimmed title button, and its lines', async () => {
		const { c, page } = form('server', 'secrets', WRITE);
		await settle(() => expect(c.macOnly()).toEqual(MAC_ONLY_FORMS['secrets/write']));
		expect(c.macOnly()?.line).toContain('Open the console on the Mac to write it.');
		const button = page.actions()[0] as TitleButton;
		expect(button).toMatchObject({ t: 'Write secret', disabled: true, mark: 'On the Mac only' });
	});

	it('leaves it as it was on the Mac, and any other form on the server', async () => {
		const mac = form('mac', 'secrets', WRITE);
		await settle(() => expect(mac.api.consoleMode).toHaveBeenCalled());
		TestBed.tick();
		expect(mac.c.macOnly()).toBeNull();
		expect(mac.page.actions()[0]).not.toHaveProperty('mark');
		const other = form('server', 'dns', { ...WRITE, key: 'edit' });
		await settle(() => expect(other.api.consoleMode).toHaveBeenCalled());
		TestBed.tick();
		expect(other.c.macOnly()).toBeNull();
	});

	it('asks what its exact request changes while its dialog is open, without its PIN', async () => {
		const { c, api } = form('server', 'dns', { ...WRITE, key: 'edit' });
		c.confirming.set(true);
		await settle(() =>
			expect(api.cloudChange).toHaveBeenCalledWith({
				method: 'POST',
				path: '/api/projects/proj_1/repos/shop/products/dns/form/edit',
				body: { id: 'rec-1', values: { env: 'staging' } },
			}),
		);
	});

	it('asks with empty ids where the screen has none yet', async () => {
		const { c, api } = form('server', 'dns', { ...WRITE, key: 'edit' }, false);
		c.confirming.set(true);
		await settle(() =>
			expect(api.cloudChange).toHaveBeenCalledWith(
				expect.objectContaining({ path: '/api/projects//repos//products/dns/form/edit' }),
			),
		);
	});
});

describe('Project settings › Connections on the server (E-D4)', () => {
	it('marks the GitHub CLI sign-in On the Mac only, and nothing on the Mac', async () => {
		for (const mode of ['server', 'mac'] as const) {
			setUp(mode, { keySource: vi.fn(async () => ({ file: null })) });
			TestBed.overrideComponent(Connections, { set: { imports: [], template: '' } });
			const fixture = TestBed.createComponent(Connections);
			fixture.componentRef.setInput('project', { id: 'p', name: 'P', keys: [], repositories: [], sshEmails: [] });
			fixture.detectChanges();
			const c = fixture.componentInstance as unknown as { onServer: () => boolean; macOnly(k: string): boolean };
			await settle(() => expect(c.onServer()).toBe(mode === 'server'));
			expect(c.macOnly('github-cli')).toBe(mode === 'server');
			expect(c.macOnly('do-read')).toBe(false);
		}
	});
});

describe('Cloud › Droplets › Create droplet on the server (E-D2)', () => {
	it('reads the console’s mode: Create Droplet waits for the Mac there', async () => {
		for (const mode of ['server', 'mac'] as const) {
			setUp(mode, {
				doCatalog: vi.fn(async () => ({ state: 'error', message: 'x' })),
				layout: vi.fn(async () => ({ state: 'error', message: 'x' })),
			});
			TestBed.overrideComponent(DoCreateScreen, { set: { imports: [], template: '' } });
			const fixture = TestBed.createComponent(DoCreateScreen);
			fixture.componentRef.setInput('step', 'region');
			fixture.detectChanges();
			const c = fixture.componentInstance as unknown as { onServer: () => boolean };
			await settle(() => expect(c.onServer()).toBe(mode === 'server'));
		}
	});
});

describe('Run › Secrets › Rotate on the server', () => {
	it('says where to rotate, with the chip before the dimmed button, instead of an unread tier', async () => {
		setUp('server', {
			rotation: vi.fn(async () => ({
				environment: 'staging',
				tier: null,
				state: {
					pending: [],
					pendingAt: null,
					requestedAt: null,
					graceAt: null,
					graceNames: [],
					lastAt: null,
					lastChanged: [],
				},
				graceDaysLeft: null,
			})),
		});
		TestBed.overrideComponent(RotateScreen, { set: { imports: [], template: '' } });
		TestBed.inject(ConsoleState).setEnvironment('staging');
		const fixture = TestBed.createComponent(RotateScreen);
		fixture.detectChanges();
		const c = fixture.componentInstance as unknown as { notes: () => Array<{ t: string }> };
		await settle(() => expect(c.notes()[0]?.t).toMatch(/^On the Mac only: new values are made on the Mac/));
		const button = TestBed.inject(PageAction).actions()[0] as TitleButton;
		expect(button).toMatchObject({ t: 'Make new values', disabled: true, mark: 'On the Mac only' });
		expect(button.run()).toBeUndefined();
	});
});

describe('Run › Secrets’ names (G-12)', () => {
	const row = (name: string, state: 'set' | 'empty' | 'missing' | 'unknown', optional = false) => ({
		name,
		expected: true,
		devOnly: false,
		optional,
		writable: true,
		requiredForRelease: false,
		mayDeployBlank: false,
		state,
	});
	const view = (rows: ReturnType<typeof row>[]): SecretsView => ({
		at: '2026-12-07T06:00:00Z',
		tier: 'staging',
		project: 'saha-textile-staging',
		environment: 'staging',
		folder: '/',
		folders: [{ folder: 'api', rows }],
		errors: [],
	});

	it('colours each name, never by a value, and rings how many of the needed names are set', () => {
		const told = nameChips(
			view([
				row('MONGODB_URI', 'set'),
				row('SHIPROCKET_PASSWORD', 'missing'),
				row('SMTP', 'empty'),
				row('X', 'empty', true),
				row('Y', 'unknown'),
			]),
		);
		expect(told?.chips).toEqual([
			{ name: 'MONGODB_URI', tone: 'g' },
			{ name: 'SHIPROCKET_PASSWORD', tone: 'r' },
			{ name: 'SMTP', tone: 'r' },
			{ name: 'X', tone: 'm' },
			{ name: 'Y', tone: 'm' },
		]);
		expect(told?.pct).toBe(25);
		expect(nameChips(view([row('OPTIONAL', 'empty', true)]))?.pct).toBe(100);
		expect(nameChips(view([]))).toBeNull();
		expect(nameChips(undefined)).toBeNull();
	});

	it('draws the card under the title, as G-12 does', () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(SecretNames);
		fixture.componentRef.setInput('view', view([row('MONGODB_URI', 'set'), row('SHIPROCKET_PASSWORD', 'missing')]));
		fixture.componentRef.setInput('label', 'Staging');
		fixture.componentRef.setInput('place', 'saha-textile-staging · staging');
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('.ch')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'Names in Infisical · Staging saha-textile-staging · staging',
		);
		expect([...el.querySelectorAll('.row .chipg')].map((c) => [c.textContent, c.className])).toEqual([
			['MONGODB_URI', 'chipg g'],
			['SHIPROCKET_PASSWORD', 'chipg r'],
		]);
		expect(el.querySelector('rc-k-ring')?.getAttribute('aria-label')).toBe('SET 50%');
		expect(el.textContent).toContain('names only, values are never read');
	});
});
