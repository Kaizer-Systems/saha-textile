import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CREATE_TABS, DoCreateScreen, PHONE_STEPS, cheapestAtLeast, gb, money, versionsPhrase } from './do-create';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';

import type { LayoutChoice } from './do-create-layout';
import type { Plan, PlanAt, PlanView } from './do-create-plans';
import type { DoCatalog, DoImage, DoRegion, DoSize, DropletDraft } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	catalog: () => DoCatalog | null;
	readAt: () => string | null;
	envs: () => string[];
	draft: () => DropletDraft;
	imageTab: WritableSignal<string>;
	appSearch: WritableSignal<string>;
	authTab: WritableSignal<string>;
	regionsOpen: WritableSignal<boolean>;
	allOs: WritableSignal<boolean>;
	allPlans: WritableSignal<boolean>;
	sliderGroup: WritableSignal<'shared' | 'dedicated'>;
	regionGroups: () => Array<{ name: string; regions: DoRegion[] }>;
	currentRegion: () => string;
	phoneRegions: () => DoRegion[];
	regionVpcs: () => unknown[];
	defaultVpc: () => unknown;
	ownVpcs: () => unknown[];
	imageTabs: () => Array<[string, string]>;
	osGroups: () => Array<{ name: string; versions: DoImage[] }>;
	chosenImage: () => DoImage | undefined;
	chosenOs: () => { name: string } | undefined;
	planOs: () => string;
	shownOs: () => Array<{ name: string; versions: DoImage[] }>;
	osFolded: () => boolean;
	osNote: () => string;
	apps: () => DoImage[];
	plans: () => unknown;
	at: () => PlanAt | null;
	view: () => PlanView | null;
	chosen: () => Plan | undefined;
	sliderSizes: () => DoSize[];
	sliders: () => Array<{ key: string; values: number[]; index: number; value: number; text: string; pct: number }>;
	sliderPick: () => DoSize | undefined;
	backupPlans: () => Array<{ key: string; note: string }>;
	allKeys: () => boolean;
	size: () => DoSize | undefined;
	cost: () => { total: number; droplet: number; hourly: number };
	summary: () => Array<[string, string]>;
	createNote: () => string;
	problems: () => string[];
	requestText: () => string;
	phoneStep: WritableSignal<number>;
	lastStep: () => boolean;
	stepChips: () => {
		chips: Array<{ i: number; on: boolean; label: string }>;
		rest: { n: number; next: number } | null;
	};
	showBar: () => boolean;
	compareOpen: WritableSignal<boolean>;
	compared: () => Plan | undefined;
	comparePair: () => Plan[] | null;
	compareRows: () => Array<[string, string, string]>;
	typed: WritableSignal<string>;
	password: WritableSignal<string>;
	password2: WritableSignal<string>;
	pin: WritableSignal<string>;
	busy: WritableSignal<boolean>;
	message: () => string;
	isProduction: () => boolean;
	emails: () => string[];
	confirmProblem: () => string;
	imageTable: () => Array<{
		items: Array<{
			head: string[];
			rows: Array<{ id: string; cells: Array<{ t: string; pill?: string }> }>;
			open: (r: { id: string }) => void;
		}>;
	}>;
	patch(p: Partial<DropletDraft>): void;
	go(tab: string): void;
	useEnvironment(environment: string): void;
	toggleRegions(e: Event): void;
	regionKey(e: KeyboardEvent): void;
	pickVpc(id: string): void;
	chooseRegion(r: DoRegion): void;
	imagesOf(kind: string): DoImage[];
	versionShown(g: { name: string; versions: DoImage[] }): DoImage | undefined;
	pickVersion(g: { versions: DoImage[] }, id: string): void;
	isChosen(i: DoImage): boolean;
	pickImage(i: DoImage | undefined): void;
	pickTab(name: string): void;
	pickOption(option: string): void;
	pickPlan(slug: string): void;
	pickSize(s: DoSize): void;
	offered(s: DoSize): boolean;
	slide(key: string, e: PointerEvent): void;
	slideMove(key: string, e: PointerEvent): void;
	slideKey(key: string, e: KeyboardEvent): void;
	setVolume(v: string): void;
	toggleKey(id: number): void;
	toggleAllKeys(): void;
	addSshKey(): void;
	setQuantity(v: string): void;
	stepQuantity(by: number): void;
	setName(v: string): void;
	setTags(v: string): void;
	phoneNext(): void;
	useCompared(): void;
	addEmail(input: HTMLInputElement): void;
	removeEmail(e: string): void;
	create(): Promise<void>;
}

const region = (slug: string, name: string, sizes: string[], available = true): DoRegion => ({
	slug,
	name,
	available,
	sizes,
	features: [],
});
const size = (slug: string, family: string, over: Partial<DoSize> = {}): DoSize =>
	({
		slug,
		description: 'Basic',
		family,
		memoryMb: 4096,
		vcpus: 2,
		diskGb: 80,
		transferTb: 4,
		priceMonthly: 24,
		priceHourly: 0.036,
		regions: ['blr1', 'sgp1'],
		available: true,
		...over,
	}) as DoSize;
const image = (id: number, over: Partial<DoImage> = {}): DoImage => ({
	id,
	slug: `img-${id}`,
	name: `Image ${id}`,
	distribution: 'Ubuntu',
	kind: 'os',
	regions: ['blr1'],
	minDiskGb: 10,
	sizeGb: null,
	createdAt: '2026-01-01T00:00:00Z',
	of: null,
	...over,
});

const BASIC = ['s-1vcpu-1gb', 's-1vcpu-2gb', 's-2vcpu-2gb', 's-2vcpu-4gb', 's-4vcpu-8gb'];
const CATALOG: DoCatalog = {
	regions: [
		region('blr1', 'Bangalore 1', [
			...BASIC,
			's-8vcpu-16gb',
			'g-2vcpu-8gb',
			'so-2vcpu-16gb',
			's5-1',
			's5-2',
			's5-4',
			'g5-2',
			'g5-4',
		]),
		region('sgp1', 'Singapore 1', [...BASIC, 'g-2vcpu-8gb']),
		region('fra1', 'Frankfurt 1', ['s-1vcpu-1gb']),
		region('ams2', 'Amsterdam 2', [], false),
		region('nyc1', 'New York 1', ['s-2vcpu-4gb-amd']),
	],
	sizes: [
		size('s-1vcpu-1gb', 'regular', { memoryMb: 1024, vcpus: 1, diskGb: 25, priceMonthly: 6, priceHourly: 0.009 }),
		size('s-1vcpu-2gb', 'regular', { memoryMb: 2048, vcpus: 1, diskGb: 50, priceMonthly: 12, priceHourly: 0.018 }),
		size('s-2vcpu-2gb', 'regular', { memoryMb: 2048, vcpus: 2, diskGb: 60, priceMonthly: 18 }),
		size('s-2vcpu-4gb', 'regular'),
		size('s-4vcpu-8gb', 'regular', { memoryMb: 8192, vcpus: 4, diskGb: 160, priceMonthly: 48 }),
		size('s-2vcpu-4gb-amd', 'amd', { description: 'Basic AMD', regions: ['nyc1'], priceMonthly: 28 }),
		size('g-2vcpu-8gb', 'general', { description: 'General Purpose', memoryMb: 8192, priceMonthly: 63 }),
		size('s5-1', 'v5shared', {
			description: 'v5 Shared',
			memoryMb: 1024,
			vcpus: 1,
			diskGb: 25,
			priceMonthly: 7,
			regions: ['blr1'],
		}),
		size('s5-2', 'v5shared', {
			description: 'v5 Shared',
			memoryMb: 2048,
			vcpus: 2,
			diskGb: 50,
			priceMonthly: 14,
			regions: ['blr1'],
		}),
		size('s5-4', 'v5shared', {
			description: 'v5 Shared',
			memoryMb: 4096,
			vcpus: 4,
			diskGb: 100,
			priceMonthly: 28,
			regions: ['blr1'],
		}),
		size('g5-2', 'v5general', {
			description: 'v5 General Purpose',
			memoryMb: 8192,
			vcpus: 2,
			diskGb: 50,
			priceMonthly: 60,
			regions: ['blr1'],
		}),
		size('g5-4', 'v5general', {
			description: 'v5 General Purpose',
			memoryMb: 4096,
			vcpus: 4,
			diskGb: 50,
			priceMonthly: 48,
			regions: ['blr1'],
		}),
	],
	images: [
		image(1, { slug: 'ubuntu-26-04-x64', name: '26.04 (LTS) x64' }),
		image(2, { slug: 'ubuntu-24-04-x64', name: '24.04 (LTS) x64' }),
		image(3, { slug: 'ubuntu-22-04-x64', name: '22.04 (LTS) x64' }),
		image(4, { slug: 'debian-13-x64', name: '13 x64', distribution: 'Debian' }),
		image(5, { slug: 'gpu-h100x1-base', name: 'AI/ML ready', distribution: 'Ubuntu' }),
		image(6, { slug: 'fedora-45-x64', name: '45 x64', distribution: 'Fedora' }),
		image(7, { slug: 'arch-x64', name: 'Rolling', distribution: 'Arch Linux' }),
		image(8, { slug: 'zeta-x64', name: 'One', distribution: 'Zeta' }),
		image(10, { slug: 'wordpress', name: 'WordPress', kind: 'app' }),
		image(11, { slug: 'docker', name: 'Docker', kind: 'app' }),
		image(20, { slug: null, name: 'before-upgrade', kind: 'snapshot' }),
		image(21, { slug: null, name: 'nightly', kind: 'backup' }),
	],
	sshKeys: [
		{ id: 1, name: 'mac', fingerprint: 'aa' },
		{ id: 2, name: 'phone', fingerprint: 'bb' },
	],
	vpcs: [
		{ id: 'vpc-default', name: 'default-blr1', region: 'blr1', ipRange: '10.0.0.0/20', isDefault: true },
		{ id: 'vpc-own', name: 'shop', region: 'blr1', ipRange: '10.1.0.0/20', isDefault: false },
		{ id: 'vpc-fra', name: 'fra', region: 'fra1', ipRange: '10.2.0.0/20', isDefault: false },
	],
	projects: [
		{ id: 'do-proj-1', name: 'saha-textile', isDefault: false },
		{ id: 'do-proj-2', name: 'First project', isDefault: true },
	],
	missing: [],
};
const ok = (data: DoCatalog = CATALOG) => ({ state: 'ok', readAt: '2026-12-07T10:00:00Z', data });

function make(
	options: {
		step?: string;
		answer?: unknown;
		projectName?: string | null;
		environments?: Array<{ name: string; cloudId: string; domains: string[] }>;
		cloud?: boolean;
		ids?: boolean;
		render?: boolean;
		repo?: boolean;
		inPage?: HTMLElement;
		/** Run › Layout's answer per environment (layout-server brief); none answers an error. */
		layouts?: Record<string, unknown>;
		/** The page opened from Run › Layout with `layout=<environment>:<server>`. */
		asked?: string;
	} = {},
) {
	const api = {
		layout: vi.fn(
			async (_p: string, _r: string, env: string) =>
				options.layouts?.[env] ?? { state: 'error', message: 'No layout read here.' },
		),
		doCatalog: vi.fn(async () => options.answer ?? ok()),
		createDroplet: vi.fn(async () => ({ id: 'job-1' })),
		phonePasskey: vi.fn(async () => null),
	};
	const router = { navigate: vi.fn(async () => true) };
	const repo = {
		cloud: options.cloud === false ? [] : [{ vendor: 'digitalocean', id: 'do1' }],
		environments: options.environments ?? [
			{ name: 'production', cloudId: 'do1', domains: ['example.com'] },
			{ name: 'staging', cloudId: 'do1', domains: ['staging.example.com'] },
		],
	};
	const ctx = {
		projectId: () => (options.ids === false ? null : 'proj-1'),
		repoId: () => (options.ids === false ? null : 'shop'),
		repo: () => (options.repo === false ? null : repo),
		project: () =>
			options.projectName === null
				? null
				: { name: options.projectName ?? 'Saha Textile', sshEmails: ['a@b.test'] },
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{ provide: ConsoleContext, useValue: ctx },
			...(options.asked
				? [
						{
							provide: ActivatedRoute,
							useValue: { queryParamMap: of(convertToParamMap({ layout: options.asked })) },
						},
					]
				: []),
		],
	});
	if (!options.render) TestBed.overrideComponent(DoCreateScreen, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(DoCreateScreen);
	options.inPage?.appendChild(fixture.nativeElement as HTMLElement);
	fixture.componentRef.setInput('step', options.step ?? 'region');
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as Screen;
	const loaded = async () => {
		await vi.waitFor(() => expect(c.catalog()).not.toBeNull());
		fixture.detectChanges();
	};
	return { c, api, router, fixture, loaded };
}

const pointer = (clientX: number, buttons = 1) =>
	({
		clientX,
		buttons,
		pointerId: 1,
		currentTarget: {
			getBoundingClientRect: () => ({ left: 0, width: 100 }),
			setPointerCapture: vi.fn(),
		},
	}) as unknown as PointerEvent;
const key = (k: string) => ({ key: k, preventDefault: vi.fn() }) as unknown as KeyboardEvent;
const input = (value: string) => Object.assign(document.createElement('input'), { value });
const regionOf = (slug: string) => CATALOG.regions.find((r) => r.slug === slug) as DoRegion;

describe('Create droplet: helpers', () => {
	it('words sizes, prices and versions, and finds the cheapest size with enough of everything', () => {
		expect(gb(512)).toBe('512 MB');
		expect(gb(1536)).toBe('1.5 GB');
		expect(money(24)).toBe('$24');
		expect(money(24.5)).toBe('$24.50');
		expect(versionsPhrase(['26.04 (LTS) x64', '24.04 (LTS) x64', '22.04 (LTS) x64'])).toBe(
			'26.04, 24.04 and 22.04 (LTS)',
		);
		expect(versionsPhrase(['13 x64'])).toBe('13');
		expect(versionsPhrase(['26.04 (LTS) x64', '25.10 x64'])).toBe('26.04 (LTS) and 25.10');
		expect(versionsPhrase([])).toBe('');
		const min = { vcpus: 2, memoryMb: 2048, diskGb: 40 };
		expect(cheapestAtLeast(CATALOG.sizes, ['v5shared'], 'blr1', min)?.slug).toBe('s5-2');
		expect(cheapestAtLeast(CATALOG.sizes, ['v5shared'], 'sgp1', min)).toBeUndefined();
		expect(CREATE_TABS).toContain('region');
		expect(PHONE_STEPS).toHaveLength(7);
	});
});

describe('Create droplet: the page', () => {
	it('reads DigitalOcean when it opens, starts from the first non-production environment and names the project', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.readAt()).toBe('2026-12-07T10:00:00Z');
		expect(c.envs()).toEqual(['production', 'staging', 'tools']);
		expect(c.draft().environment).toBe('staging');
		// "Saha Textile" here is the DigitalOcean project "saha-textile".
		await vi.waitFor(() => expect(c.draft().projectId).toBe('do-proj-1'));
	});

	it('falls back to the default DigitalOcean project, and to staging when no environment runs on this account', async () => {
		const other = make({ projectName: 'Something else' });
		await other.loaded();
		await vi.waitFor(() => expect(other.c.draft().projectId).toBe('do-proj-2'));
		const none = make({ projectName: null, environments: [], cloud: false });
		expect(none.c.envs()).toEqual(['staging', 'tools']);
		const prodOnly = make({ environments: [{ name: 'production', cloudId: 'do1', domains: [] }] });
		expect(prodOnly.c.draft().environment).toBe('production');
		const noProjects = make({ answer: ok({ ...CATALOG, projects: [] }) });
		await noProjects.loaded();
		expect(noProjects.c.draft().projectId).toBeNull();
	});

	it('shows nothing for a catalog that could not be read', async () => {
		const { c, api } = make({ answer: { state: 'failed', message: 'down' } });
		await vi.waitFor(() => expect(api.doCatalog).toHaveBeenCalled());
		expect(c.catalog()).toBeNull();
		expect(c.readAt()).toBeNull();
		expect(c.problems()).toEqual([]);
		expect(c.regionVpcs()).toEqual([]);
		expect(c.imagesOf('os')).toEqual([]);
		expect(c.plans()).toBeNull();
		expect(c.at()).toBeNull();
		expect(c.view()).toBeNull();
		expect(c.backupPlans()[0]?.note).toContain('$0');
		expect(c.phoneRegions()).toEqual([]);
		expect(c.allKeys()).toBe(false);
		expect(c.currentRegion()).toBe('blr1');
		expect(c.osNote()).toBe('');
		c.pickTab('Basic');
		c.toggleAllKeys();
		expect(c.draft().sshKeyIds).toEqual([]);
		expect(c.compared()).toBeUndefined();
		expect(c.comparePair()).toBeNull();
		expect(c.compareRows()).toEqual([]);
		c.useCompared();
		expect(c.compareOpen()).toBe(false);
		expect(c.regionGroups()).toEqual([]);
		expect(c.chosenImage()).toBeUndefined();
		c.pickOption('amd');
		expect(c.sliderSizes()).toEqual([]);
		expect(c.sliderPick()).toBeUndefined();
	});

	it('says why a list stays empty in the API’s words, never blaming the key for the account’s refusal', async () => {
		const why =
			'DigitalOcean refused to list volumes for this account, while the key read the rest, so the key itself is working. DigitalOcean refuses reads like these for the whole account, for example while a balance is overdue (Billing in DigitalOcean). Those choices stay empty until it does.';
		const said = async (answer: unknown) => {
			const r = make({ answer: answer as never, render: true });
			await r.loaded();
			return (r.fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
		};
		const refused = await said(ok({ ...CATALOG, missing: ['volumes'], missingWhy: why }));
		expect(refused).toContain(why);
		expect(refused).not.toMatch(/the key may read|did not let this key/);
		// An older console API sends no words: the lists are named, and the key is not blamed.
		expect(await said(ok({ ...CATALOG, missing: ['VPCs', 'volumes'] }))).toContain(
			'DigitalOcean did not answer for VPCs, volumes. Those choices stay empty until it does.',
		);
	});

	it('works without the repository, and opens on an empty tab when DigitalOcean lists no plan at all', async () => {
		const bare = make({ repo: false });
		expect(bare.c.envs()).toEqual(['staging', 'tools']);
		const empty = make({ answer: ok({ ...CATALOG, sizes: [], regions: [region('blr1', 'Bangalore 1', [])] }) });
		await empty.loaded();
		expect(empty.c.at()).toEqual({ tab: '', option: '', disk: '' });
	});

	it('goes to Create, and starts a new draft for another environment keeping the keys and project', () => {
		const { c, router } = make();
		c.go('confirm');
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { tab: 'confirm' },
			queryParamsHandling: 'merge',
		});
		c.toggleKey(1);
		c.useEnvironment('production');
		expect(c.draft().environment).toBe('production');
		expect(c.draft().sshKeyIds).toEqual([1]);
		expect(c.isProduction()).toBe(true);
	});

	it('makes production small and says it is resized before launch, with its disk left alone (SC1)', async () => {
		const { c, loaded, fixture } = make({ render: true });
		// Before DigitalOcean's sizes are read, the plan is named by its code.
		c.useEnvironment('production');
		expect(c.resizeNote()).toContain('CPU and RAM only, to s-4vcpu-8gb before launch');
		await loaded();
		expect(c.draft().size).toBe('s-2vcpu-4gb');
		expect(c.resizeNote()).toContain('CPU and RAM only, to 4 vCPU · 8 GB before launch');
		fixture.detectChanges();
		const words = (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ');
		expect(words).toContain('It is then resized, CPU and RAM only, to 4 vCPU · 8 GB before launch');
		c.useEnvironment('staging');
		expect(c.resizeNote()).toBe('');
	});
});

describe('Create droplet: region', () => {
	it('lists the regions taking droplets by continent, opens and closes the list, and names the chosen one', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.regionGroups().map((g) => [g.name, g.regions.map((r) => r.slug)])).toEqual([
			['North America', ['nyc1']],
			['Europe', ['fra1']],
			['Asia', ['blr1', 'sgp1']],
		]);
		expect(c.currentRegion()).toBe('Bangalore · Datacenter 1 · BLR1');
		const e = { preventDefault: vi.fn() } as unknown as Event;
		c.toggleRegions(e);
		expect(c.regionsOpen()).toBe(true);
		c.regionKey(key('Escape'));
		expect(c.regionsOpen()).toBe(false);
		c.regionKey(key('ArrowDown'));
		expect(c.regionsOpen()).toBe(true);
		c.regionKey(key('Tab'));
		expect(c.regionsOpen()).toBe(true);
		c.patch({ region: 'xyz9' });
		expect(c.currentRegion()).toBe('xyz9');
	});

	it('keeps the private network only where it lives, and moves a plan the new region lacks', async () => {
		const { c, loaded } = make();
		await loaded();
		c.chooseRegion(regionOf('ams2'));
		expect(c.draft().region).toBe('blr1');
		c.pickVpc('vpc-own');
		c.chooseRegion(regionOf('sgp1'));
		expect(c.draft().vpcId).toBeNull();
		c.chooseRegion(regionOf('blr1'));
		c.pickVpc('vpc-own');
		expect(c.ownVpcs()).toHaveLength(1);
		expect(c.defaultVpc()).toMatchObject({ id: 'vpc-default' });
		c.chooseRegion(regionOf('blr1'));
		expect(c.draft().vpcId).toBe('vpc-own');
		c.pickVpc('');
		expect(c.draft().vpcId).toBeNull();
		// Frankfurt offers only the $6 plan: the $24 plan moves there.
		c.chooseRegion(regionOf('fra1'));
		expect(c.draft()).toMatchObject({ region: 'fra1', size: 's-1vcpu-1gb', sizeFamily: 'regular' });
		// New York offers no Regular plan: the plan stays, and the page says it is not offered.
		c.chooseRegion(regionOf('nyc1'));
		expect(c.draft().size).toBe('s-1vcpu-1gb');
		expect(c.problems().join(' ')).toContain('not offered');
	});

	it('offers the owner’s two regions on the phone, and the chosen one when it is another', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.phoneRegions().map((r) => r.slug)).toEqual(['sgp1', 'blr1']);
		c.chooseRegion(regionOf('fra1'));
		expect(c.phoneRegions().map((r) => r.slug)).toEqual(['sgp1', 'blr1', 'fra1']);
	});
});

describe('Create droplet: image', () => {
	it('draws one row per distribution, newest first, folds the list, and leaves GPU images out', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.imageTabs().map((t) => t[1])).toEqual(['OS', 'Solutions', 'Custom images', 'Snapshots', 'Backups']);
		expect(c.osGroups().map((g) => g.name)).toEqual(['Ubuntu', 'Debian', 'Fedora', 'Arch Linux', 'Zeta']);
		expect(c.osGroups()[0]?.versions.map((v) => v.id)).toEqual([1, 2, 3]);
		expect(c.planOs()).toBe('Ubuntu');
		expect(c.osNote()).toBe(
			'Ubuntu lists 26.04, 24.04 and 22.04 (LTS). The version the console starts from follows the Ubuntu decision you have open.',
		);
		expect(c.shownOs().map((g) => g.name)).toEqual(['Ubuntu', 'Debian', 'Fedora']);
		expect(c.osFolded()).toBe(true);
		const zeta = c.osGroups()[4] as { name: string; versions: DoImage[] };
		c.pickImage(c.versionShown(zeta));
		expect(c.shownOs().map((g) => g.name)).toEqual(['Ubuntu', 'Debian', 'Fedora', 'Zeta']);
		c.allOs.set(true);
		expect(c.osFolded()).toBe(false);
		const ubuntu = c.osGroups()[0] as { name: string; versions: DoImage[] };
		expect(c.versionShown(ubuntu)?.id).toBe(1);
		c.pickVersion(ubuntu, '2');
		expect(c.draft().image).toBe('ubuntu-24-04-x64');
		expect(c.versionShown(ubuntu)?.id).toBe(2);
		c.pickVersion(ubuntu, 'nope');
		expect(c.draft().image).toBe('ubuntu-24-04-x64');
	});

	it('opens on the image list for the Image list open tab', () => {
		const { c, fixture } = make({ step: 'image' });
		expect(c.allOs()).toBe(true);
		expect(c.phoneStep()).toBe(1);
		fixture.componentRef.setInput('step', 'imageOpen');
		expect(c.phoneStep()).toBe(1);
	});

	it('searches the Marketplace, picks snapshots and backups by id, and keeps only tabs with images', async () => {
		const { c, loaded } = make();
		await loaded();
		c.appSearch.set('dock');
		expect(c.apps().map((a) => a.name)).toEqual(['Docker']);
		c.appSearch.set('');
		expect(c.apps().map((a) => a.name)).toEqual(['Docker', 'WordPress']);
		c.pickImage(undefined);
		const snapshot = c.imagesOf('snapshot')[0] as DoImage;
		c.pickImage(snapshot);
		expect(c.draft()).toMatchObject({ imageKind: 'snapshot', image: 20 });
		expect(c.isChosen(snapshot)).toBe(true);
		expect(c.chosenOs()).toBeUndefined();
		c.pickImage(c.imagesOf('app')[0]);
		expect(c.draft().image).toBe('wordpress');
		const plain = make({ answer: ok({ ...CATALOG, images: CATALOG.images.slice(0, 4) }) });
		await plain.loaded();
		expect(plain.c.imageTabs().map((t) => t[0])).toEqual(['os', 'app', 'custom']);
		const noUbuntu = make({ answer: ok({ ...CATALOG, images: CATALOG.images.slice(3, 4) }) });
		await noUbuntu.loaded();
		expect(noUbuntu.c.osNote()).toBe('');
	});

	it('draws snapshots and backups as a table and picks one from its row', async () => {
		const { c, loaded } = make({
			answer: ok({
				...CATALOG,
				images: [
					...CATALOG.images,
					image(22, { slug: null, name: 'old', kind: 'snapshot', sizeGb: 5, regions: [] }),
				],
			}),
		});
		await loaded();
		c.imageTab.set('backup');
		let table = c.imageTable()[0]?.items[0] as ReturnType<Screen['imageTable']>[number]['items'][number];
		expect(table.head).toEqual(['Name', 'Droplet', 'Made', 'Size', 'Smallest disk', 'Regions']);
		expect(table.rows[0]?.cells.map((x) => x.t)).toEqual([
			'nightly',
			'—',
			expect.any(String),
			'—',
			'10 GB',
			'blr1',
		]);
		table.open({ id: '21' });
		table.open({ id: 'nope' });
		table = c.imageTable()[0]?.items[0] as typeof table;
		expect(table.rows[0]?.cells[0]?.pill).toBe('c');
		c.imageTab.set('snapshot');
		table = c.imageTable()[0]?.items[0] as typeof table;
		expect(table.head).toEqual(['Name', 'Made', 'Size', 'Smallest disk', 'Regions']);
		expect(table.rows[0]?.cells[0]?.pill).toBeUndefined();
		expect(table.rows[1]?.cells.map((x) => x.t).slice(2)).toEqual(['5 GB', '10 GB', '—']);
	});
});

describe('Create droplet: plan', () => {
	it('opens on the agreed plan, in its tab, with DigitalOcean’s tabs read live', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.at()).toEqual({ tab: 'Basic', option: '', disk: 's' });
		expect(c.view()?.tabs.map((t) => t.name)).toEqual(['Basic', 'General Purpose', 'Storage-Optimized']);
		expect(c.chosen()?.slug).toBe('s-2vcpu-4gb');
		expect(c.view()?.rows.find((r) => r.on)?.envPlan).toBe(true);
	});

	it('moves between tabs and CPU options, choosing the first plan there, or keeping the plan where none can be made', async () => {
		const { c, loaded } = make();
		await loaded();
		c.pickTab('General Purpose');
		expect(c.draft()).toMatchObject({ size: 'g-2vcpu-8gb', sizeFamily: 'general' });
		c.pickTab('Storage-Optimized');
		expect(c.draft().size).toBe('g-2vcpu-8gb');
		expect(c.at()?.tab).toBe('Storage-Optimized');
		expect(c.view()?.none).toBe(true);
		c.pickTab('Basic');
		expect(c.draft().size).toBe('s-1vcpu-1gb');
		c.pickOption('amd');
		// Premium AMD is in New York only: the tab shows it, the plan stays.
		expect(c.draft().size).toBe('s-1vcpu-1gb');
		expect(c.at()).toEqual({ tab: 'Basic', option: 'amd', disk: 's' });
		c.pickPlan('s-2vcpu-4gb');
		expect(c.at()?.option).toBe('');
		// A plan the page does not draw (a v5 size): the first tab opens.
		c.patch({ size: 's5-2' });
		expect(c.at()?.tab).toBe('Basic');
		expect(c.chosen()).toBeUndefined();
	});

	it('keeps the sliders for DigitalOcean’s newer sizes: real sizes only, by pointer and by arrow key', async () => {
		const { c, loaded } = make();
		await loaded();
		c.sliderGroup.set('shared');
		const [cpu] = c.sliders();
		expect(cpu?.values).toEqual([1, 2, 4]);
		c.slide('vcpus', pointer(100));
		expect(c.draft().size).toBe('s5-4');
		c.slideMove('vcpus', pointer(0, 0));
		expect(c.draft().size).toBe('s5-4');
		c.slideMove('vcpus', pointer(0));
		expect(c.draft().size).toBe('s5-4');
		c.slide('memoryMb', pointer(0));
		c.slide('diskGb', pointer(0));
		expect(c.draft().size).toBe('s5-1');
		c.slideKey('vcpus', key('ArrowRight'));
		expect(c.sliders()[0]?.index).toBe(1);
		c.slideKey('vcpus', key('Enter'));
		c.slideKey('nothing', key('ArrowLeft'));
		c.slide('nothing', pointer(50));
		expect(c.sliderPick()?.slug).toBe('s5-2');
		c.pickSize(c.sliderPick() as DoSize);
		expect(c.draft().size).toBe('s5-2');
		c.pickSize(CATALOG.sizes[5] as DoSize);
		expect(c.draft().size).toBe('s5-2');
		c.sliderGroup.set('dedicated');
		expect(c.sliders()[0]?.values).toEqual([2, 4]);
		c.slide('vcpus', pointer(100));
		expect(c.draft().size).toBe('g5-4');
		c.slide('memoryMb', pointer(100));
		expect(c.draft().size).toBe('g5-4');
		const none = make({ answer: ok({ ...CATALOG, sizes: [] }) });
		await none.loaded();
		expect(none.c.sliders()[0]?.values).toEqual([]);
		expect(none.c.sliders()[0]?.text).toBe('0');
	});
});

describe('Create droplet: storage, authentication, name', () => {
	it('words backups from the plan’s price, and keeps a volume within DigitalOcean’s limits', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.backupPlans().map((p) => [p.key, p.note])).toEqual([
			['weekly', 'kept 4 weeks · +$4.80/mo (20%)'],
			['daily', 'kept 7 days · +$7.20/mo (30%)'],
		]);
		c.setVolume('abc');
		expect(c.draft().volumeGb).toBe(0);
		c.setVolume('0');
		expect(c.draft().volumeGb).toBe(1);
		c.setVolume('99999');
		expect(c.draft().volumeGb).toBe(16384);
	});

	it('ticks keys one by one or all, and opens DigitalOcean’s own SSH keys page to add one', async () => {
		const { c, loaded } = make();
		await loaded();
		c.toggleKey(1);
		expect(c.allKeys()).toBe(false);
		c.toggleAllKeys();
		expect(c.draft().sshKeyIds).toEqual([1, 2]);
		expect(c.allKeys()).toBe(true);
		c.toggleAllKeys();
		expect(c.draft().sshKeyIds).toEqual([]);
		c.toggleKey(2);
		c.toggleKey(2);
		expect(c.draft().sshKeyIds).toEqual([]);
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		c.addSshKey();
		expect(open).toHaveBeenCalledWith('https://cloud.digitalocean.com/account/security', '_blank', 'noopener');
		open.mockRestore();
		c.authTab.set('password');
		expect(c.authTab()).toBe('password');
	});

	it('sets how many, the names and the tags', async () => {
		const { c, loaded } = make();
		await loaded();
		c.stepQuantity(1);
		expect(c.draft().names).toHaveLength(2);
		c.setQuantity('3');
		expect(c.draft().names).toHaveLength(3);
		c.stepQuantity(-5);
		expect(c.draft().quantity).toBe(1);
		c.setQuantity('x');
		expect(c.draft().quantity).toBe(1);
		c.setName('   ');
		c.setName('shop-staging');
		expect(c.draft().names).toEqual(['shop-staging']);
		c.setTags('saha-textile, web  web,,');
		expect(c.draft().tags).toEqual(['saha-textile', 'web']);
	});
});

describe('Create droplet: the Summary', () => {
	it('sums up the plan as DigitalOcean does, with extras when chosen, and says what Create still needs', async () => {
		const { c, loaded } = make();
		await loaded();
		expect(c.summary()).toEqual([
			['Plan type', 'Basic'],
			['CPU option', 'Regular'],
			['vCPU', '2'],
			['RAM', '4 GB'],
			['Disk', '80 GB'],
			['Bandwidth', '4 TB'],
			['Slug', 's-2vcpu-4gb'],
			['Region', 'Bangalore · BLR1'],
		]);
		expect(c.cost()).toMatchObject({ droplet: 24, total: 24 });
		expect(c.createNote()).toBe('Select an SSH key to create this droplet. Create asks your PIN.');
		c.toggleKey(1);
		expect(c.createNote()).toBe('Create asks your PIN.');
		c.patch({ volumeGb: 100, backups: 'weekly', quantity: 2, names: ['a', 'a-2'] });
		expect(c.summary().slice(8)).toEqual([
			['Volume', '100 GB · $10.00/mo'],
			['Backups', 'weekly · $4.80/mo'],
			['Droplets', '2'],
		]);
		c.patch({ region: 'nyc1', quantity: 1, names: ['a'] });
		expect(c.createNote()).toMatch(/^Image: .* Create asks your PIN\.$/);
		expect(JSON.parse(c.requestText())).toMatchObject({ name: 'a', region: 'nyc1' });
		c.patch({ size: 'nothing', region: 'xyz9' });
		expect(
			c
				.summary()
				.slice(0, 8)
				.map((r) => r[1]),
		).toEqual(['—', '—', '—', '—', '—', '—', 'nothing', 'xyz9']);
	});
});

describe('Create droplet: the console’s own server (tools brief)', () => {
	const tools = (c: Screen) => c.useEnvironment('tools');
	const vol = (over: Record<string, unknown> = {}) => ({
		id: 'vol-1',
		name: 'saha-textile-release-console-data',
		region: 'blr1',
		sizeGb: 10,
		dropletIds: [] as number[],
		...over,
	});
	const withTools = (volumes?: ReturnType<typeof vol>[]) => ok({ ...CATALOG, ...(volumes ? { volumes } : {}) });
	interface Tools {
		isTools: () => boolean;
		toolsAgreed: () => string;
		toolsVolume: () => { found: boolean; stop: string; tone: string; words: string } | null;
	}

	it('is a third choice beside the environments, starting from the agreed tools server', async () => {
		const { c, loaded } = make({ answer: withTools() });
		await loaded();
		const t = c as unknown as Screen & Tools;
		expect(c.envs()).toEqual(['production', 'staging', 'tools']);
		expect(t.isTools()).toBe(false);
		expect(t.toolsVolume()).toBeNull();
		tools(c);
		expect(t.isTools()).toBe(true);
		expect(c.draft()).toMatchObject({
			environment: 'tools',
			region: 'blr1',
			size: 's-1vcpu-1gb',
			volumeName: 'saha-textile-release-console-data',
			names: ['proj-1-tools'],
		});
		expect(t.toolsAgreed()).toBe('$6, BLR1');
		expect(c.view()?.rows.find((r) => r.envPlan)?.plan.slug).toBe('s-1vcpu-1gb');
		// No production-only account starts on the tools server.
		const prodOnly = make({ environments: [{ name: 'production', cloudId: 'do1', domains: [] }] });
		expect(prodOnly.c.draft().environment).toBe('production');
	});

	it('says where its volume stands: none (made here, counted), found (attached, not counted), or unusable', async () => {
		const missing = make({ answer: withTools() });
		await missing.loaded();
		tools(missing.c);
		const m = missing.c as unknown as Screen & Tools;
		expect(m.toolsVolume()).toEqual({
			found: false,
			stop: '',
			tone: 'c',
			words: 'made here, 10 GB, $1.00/mo',
		});
		expect(missing.c.cost()).toMatchObject({ droplet: 6, total: 7 });
		expect(missing.c.summary().find((r) => r[0] === 'Volume')).toEqual([
			'Volume',
			'10 GB · $1.00/mo · saha-textile-release-console-data',
		]);
		const found = make({ answer: withTools([vol()]) });
		await found.loaded();
		tools(found.c);
		expect((found.c as unknown as Tools).toolsVolume()).toMatchObject({
			found: true,
			stop: '',
			tone: 'g',
			words: 'attached; nothing is made',
		});
		expect(found.c.cost()).toMatchObject({ total: 6 });
		expect(found.c.summary().find((r) => r[0] === 'Volume')?.[1]).toBe(
			'10 GB · attached · saha-textile-release-console-data',
		);
		const away = make({ answer: withTools([vol({ region: 'sgp1' })]) });
		await away.loaded();
		tools(away.c);
		expect((away.c as unknown as Tools).toolsVolume()).toMatchObject({
			stop: 'saha-textile-release-console-data is in SGP1: a volume cannot change region. Pick SGP1 or make the server there.',
			tone: 'a',
			words: 'in SGP1: cannot change region',
		});
		// The read key may not list volumes: the create job looks it up by name.
		const unread = make({ answer: ok({ ...CATALOG, missing: ['volumes'] }) });
		await unread.loaded();
		tools(unread.c);
		expect((unread.c as unknown as Tools).toolsVolume()).toEqual({
			found: false,
			stop: '',
			tone: 'm',
			words: 'Create looks it up by name',
		});
		const busy = make({ answer: withTools([vol({ dropletIds: [9] })]) });
		await busy.loaded();
		tools(busy.c);
		expect((busy.c as unknown as Tools).toolsVolume()).toMatchObject({
			stop: 'saha-textile-release-console-data is attached to another droplet.',
			words: 'attached to another droplet',
		});
	});

	it('names the region alone when DigitalOcean lists no tools plan', async () => {
		const { c, loaded } = make({ answer: ok({ ...CATALOG, sizes: [] }) });
		await loaded();
		expect((c as unknown as Tools).toolsAgreed()).toBe('BLR1');
	});
});

describe('Create droplet: one of a layout’s servers (layout-server brief)', () => {
	interface Layouts {
		layoutServers: () => LayoutChoice[];
		layoutChoice: () => LayoutChoice | null;
		layoutStopWhy: () => string;
		layoutNoteWhy: () => string;
		layoutVol: () => { title: string; words: string; gb: number } | null;
		layoutBootWords: () => string | null;
		stop: () => string;
		useLayout(c: LayoutChoice): void;
		layoutChosen(c: LayoutChoice): boolean;
	}
	const L = (c: Screen) => c as unknown as Screen & Layouts;
	/** Run › Layout's answer for production: its branch's file names db-2, which has no droplet yet. */
	const layoutView = (dbDroplet = false) => ({
		state: 'ok',
		readAt: '2026-12-07T10:00:00Z',
		data: {
			environment: 'production',
			target: 'production',
			branch: 'main',
			plan: {
				source: 'file',
				committed: {
					servers: {
						'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] },
						'db-2': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['search'], volume: 20 },
					},
				},
			},
			servers: [
				{ name: 'web-1', droplet: true },
				{ name: 'db-2', droplet: dbDroplet },
			],
		},
	});
	/** GitHub failing for staging's layout: the read fails, and staging offers nothing. */
	const failing = { then: (_: unknown, no: (e: Error) => void) => no(new Error('GitHub answered 500.')) };
	const read = async (c: Screen) => vi.waitFor(() => expect(L(c).layoutServers()).toHaveLength(1));

	it('offers a layout server with no droplet as a chip, and sets the page from its layout', async () => {
		const { c, api, loaded } = make({ layouts: { production: layoutView(), staging: failing } });
		await loaded();
		await read(c);
		const t = L(c);
		expect(api.layout).toHaveBeenCalledWith('proj-1', 'shop', 'production');
		expect(api.layout).toHaveBeenCalledWith('proj-1', 'shop', 'staging');
		expect(t.layoutChoice()).toBeNull();
		const db2 = t.layoutServers()[0] as LayoutChoice;
		expect(t.layoutChosen(db2)).toBe(false);
		c.patch({ sshKeyIds: [1] });
		t.useLayout(db2);
		expect(c.draft()).toMatchObject({
			environment: 'production',
			layoutServer: 'db-2',
			region: 'blr1',
			size: 's-1vcpu-2gb',
			volumeGb: 20,
			names: ['proj-1-production-db-2'],
			tags: ['proj-1', 'proj-1-production', 'proj-1-production-db-2'],
			sshKeyIds: [1],
			projectId: 'do-proj-1',
		});
		expect(t.layoutChosen(db2)).toBe(true);
		expect(t.layoutChoice()).toEqual(db2);
		expect(
			c
				.view()
				?.rows.filter((r) => r.envPlan)
				.map((r) => r.plan.slug),
		).toEqual(['s-1vcpu-2gb']);
		expect(t.layoutVol()).toEqual({
			title: "Attach db-2's volume from the layout",
			words: 'Made with the droplet, in its region: the layout gives db-2 a 20 GB volume. Its first boot mounts it.',
			gb: 20,
		});
		expect(t.layoutBootWords()).toBe(
			"db-2's first-boot file: the layout file production.yaml at main, its parts (search), its own keys and tunnel",
		);
		expect(c.cost().total).toBe(14);
		expect(t.stop()).toBe('');
		// LS2 A: another plan is said; another region keeps Create dimmed.
		c.patch({ size: 's-2vcpu-4gb' });
		expect(t.layoutNoteWhy()).toBe(
			'The layout still names s-1vcpu-2gb and a 20 GB volume for db-2 until you change it on Run › Layout.',
		);
		expect(t.stop()).toBe('');
		c.patch({ region: 'sgp1' });
		expect(t.layoutStopWhy()).toContain("db-2's layout puts it in BLR1");
		expect(t.stop()).toBe(t.layoutStopWhy());
		// The environment's own server again.
		c.useEnvironment('production');
		expect(c.draft().layoutServer).toBeUndefined();
		expect(t.layoutChoice()).toBeNull();
		expect(t.layoutVol()).toBeNull();
		expect(t.layoutBootWords()).toBeNull();
		expect(
			c
				.view()
				?.rows.filter((r) => r.envPlan)
				.map((r) => r.plan.slug),
		).toEqual(['s-2vcpu-4gb']);
	});

	it('names a layout server after the project even before the console knows which project is open', () => {
		const { c } = make({ ids: false });
		L(c).useLayout({
			environment: 'production',
			server: 'db-2',
			target: 'production',
			branch: 'main',
			region: 'blr1',
			size: 's-1vcpu-2gb',
			volume: 0,
			parts: ['search'],
		});
		expect(c.draft().names).toEqual(['project-production-db-2']);
	});

	it('opens with the server Run › Layout asked for, then drops it from the address', async () => {
		const { c, router, loaded } = make({ layouts: { production: layoutView() }, asked: 'production:db-2' });
		await loaded();
		await vi.waitFor(() => expect(c.draft().layoutServer).toBe('db-2'));
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { layout: null },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
		// A server that has a droplet by now: the page stays as it opens.
		const other = make({ layouts: { production: layoutView(true) }, asked: 'production:db-2' });
		await other.loaded();
		await vi.waitFor(() =>
			expect(other.router.navigate).toHaveBeenCalledWith(
				[],
				expect.objectContaining({ queryParams: { layout: null } }),
			),
		);
		expect(other.c.draft().layoutServer).toBeUndefined();
	});

	it('goes back to the environment’s own server once its layout server has a droplet, and keeps its words meanwhile', async () => {
		const { c, loaded } = make({ layouts: { production: layoutView() } });
		await loaded();
		await read(c);
		c.patch({ environment: 'production', layoutServer: 'web-1' });
		await vi.waitFor(() => expect(c.draft().layoutServer).toBeUndefined());
		expect(c.draft().environment).toBe('production');
		// While the layouts are still being read: the draft's own words, and nothing is reset.
		const slow = make({ layouts: { production: new Promise(() => undefined) } });
		await slow.loaded();
		slow.c.patch({ environment: 'production', layoutServer: 'db-2', region: 'blr1', volumeGb: 20 });
		expect(L(slow.c).layoutChoice()).toMatchObject({ server: 'db-2', branch: null, volume: 20 });
		expect(slow.c.draft().layoutServer).toBe('db-2');
	});

	it('keeps a layout server’s draft when a refetch fails, says why, and resets it only on a read (review R3 #5)', async () => {
		const layouts: Record<string, unknown> = { production: layoutView() };
		const { c, loaded } = make({ layouts });
		await loaded();
		await read(c);
		const t = L(c);
		t.useLayout(t.layoutServers()[0] as LayoutChoice);
		// The owner's own choices on that server's draft.
		c.patch({ size: 's-2vcpu-4gb', volumeGb: 40 });
		const kept = c.draft();
		const why = () => (c as unknown as { layoutReadWhy: () => string }).layoutReadWhy();
		const queries = TestBed.inject(QueryClient);
		const refetch = async () => {
			await queries.invalidateQueries({ queryKey: ['layout'] });
			await queries.invalidateQueries({ queryKey: ['layout-servers'] });
		};
		expect(why()).toBe('');
		// A refetch (window focus) whose read GitHub refuses: the draft stays, and the banner says why.
		layouts['production'] = { state: 'error', message: 'GitHub answered 500.' };
		await refetch();
		await vi.waitFor(() =>
			expect(why()).toBe(
				"production's layout could not be read (GitHub answered 500.), so the draft for db-2 stays as it is.",
			),
		);
		expect(c.draft()).toEqual(kept);
		// Then no answer at all: the same.
		layouts['production'] = failing;
		await refetch();
		await vi.waitFor(() => expect(why()).toContain('(it did not answer)'));
		expect(c.draft()).toEqual(kept);
		// A read that says db-2 has a droplet now: then, and only then, the environment's own server.
		layouts['production'] = layoutView(true);
		await refetch();
		await vi.waitFor(() => expect(c.draft().layoutServer).toBeUndefined());
		expect(c.draft().environment).toBe('production');
		expect(why()).toBe('');
	});

	it('draws the chip, the banner, the plan, the volume, the first-boot file and the phone’s bar (L1, P1, P2)', async () => {
		// Ubuntu in both regions here, so only the layout's region keeps Create dimmed.
		const both = CATALOG.images.map((i) => (i.id === 1 ? { ...i, regions: ['blr1', 'sgp1'] } : i));
		const { c, fixture, loaded } = make({
			render: true,
			answer: ok({ ...CATALOG, images: both }),
			layouts: { production: layoutView() },
		});
		await loaded();
		await read(c);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		const text = () => el.textContent?.replace(/\s+/g, ' ') ?? '';
		const button = (sel: string, has: string) =>
			[...el.querySelectorAll<HTMLButtonElement>(sel)].find((b) =>
				b.textContent?.includes(has),
			) as HTMLButtonElement;
		const chip = () => button('[role=radio]', 'layout · production · db-2');
		expect(chip().getAttribute('aria-checked')).toBe('false');
		chip().click();
		fixture.detectChanges();
		expect(chip().getAttribute('aria-checked')).toBe('true');
		expect(button('[role=radio]', 'production').getAttribute('aria-checked')).toBe('false');
		expect(text()).toContain("New droplet for db-2, a server of production's layout (main) with no droplet yet");
		expect(text()).toContain(
			"The console starts from the layout's db-2: BLR1, s-1vcpu-2gb, its 20 GB volume and its own first-boot file; change anything before you create.",
		);
		expect(text()).toContain('layout plan · db-2');
		expect(text()).toContain('the other servers reach it on the private address.');
		expect(text()).toContain(
			"db-2's first-boot file: the layout file production.yaml at main, its parts (search), its own keys and tunnel, filled in on this Mac when you create.",
		);
		// The layout's volume: unticked, then back to its 20 GB.
		button('button[role=checkbox]', "Attach db-2's volume from the layout").click();
		fixture.detectChanges();
		expect(c.draft().volumeGb).toBe(0);
		expect(text()).toContain('The layout still names s-1vcpu-2gb and a 20 GB volume for db-2');
		button('button[role=checkbox]', "Attach db-2's volume from the layout").click();
		fixture.detectChanges();
		expect(c.draft().volumeGb).toBe(20);
		// The first-boot file stays on.
		button('button[role=checkbox]', 'Startup scripts').click();
		expect(c.draft().firstBoot).toBe(true);
		// Another region: the amber banner, and Create dimmed on the laptop and on the phone's last step.
		c.patch({ region: 'sgp1', sshKeyIds: [1] });
		fixture.detectChanges();
		expect(text()).toContain("db-2's layout puts it in BLR1");
		expect(button('button', 'Create Droplet').disabled).toBe(true);
		TestBed.inject(Viewport).phone.set(true);
		fixture.detectChanges();
		expect(text()).toContain('db-2 · SGP1');
		c.phoneStep.set(PHONE_STEPS.length - 1);
		fixture.detectChanges();
		expect(c.problems()).toEqual([]);
		expect(button('button', 'Create Droplet').disabled).toBe(true);
		c.patch({ region: 'blr1' });
		fixture.detectChanges();
		expect(button('button', 'Create Droplet').disabled).toBe(false);
		TestBed.inject(Viewport).phone.set(false);
	});
});

describe('Create droplet: the phone', () => {
	it('shows four step chips around the open step, ticks the done ones, and goes on with Next', () => {
		const { c, router } = make();
		expect(c.stepChips()).toEqual({
			chips: [
				{ i: 0, on: true, label: 'Region' },
				{ i: 1, on: false, label: 'Image' },
				{ i: 2, on: false, label: 'Plan' },
				{ i: 3, on: false, label: 'Storage' },
			],
			rest: { n: 3, next: 4 },
		});
		c.phoneStep.set(2);
		expect(c.stepChips().chips.map((s) => s.label)).toEqual(['Region ✓', 'Image ✓', 'Plan', 'Storage']);
		c.phoneStep.set(6);
		expect(c.stepChips()).toMatchObject({ rest: null });
		expect(c.stepChips().chips.map((s) => s.label)).toEqual(['Storage ✓', 'Sign-in ✓', 'Network ✓', 'Name']);
		expect(c.lastStep()).toBe(true);
		c.phoneNext();
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { tab: 'confirm' },
			queryParamsHandling: 'merge',
		});
		c.phoneStep.set(0);
		c.phoneNext();
		expect(c.phoneStep()).toBe(1);
	});

	it('fills the phone page, following its height, so the price bar sits on the tab bar', async () => {
		const seen: Array<{ cb: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> =
			[];
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe = vi.fn();
				disconnect = vi.fn();
				constructor(cb: () => void) {
					seen.push({ cb, observe: this.observe, disconnect: this.disconnect });
				}
			},
		);
		const page = Object.assign(document.createElement('div'), { className: 'pbody' });
		Object.defineProperty(page, 'clientHeight', { value: 700 });
		document.body.appendChild(page);
		const { c, fixture } = make({ inPage: page });
		await fixture.whenStable();
		expect(seen).toHaveLength(1);
		expect(seen[0]?.observe).toHaveBeenCalledWith(page);
		seen[0]?.cb();
		expect((c as unknown as { fill: () => number }).fill()).toBe(680);
		fixture.destroy();
		expect(seen[0]?.disconnect).toHaveBeenCalled();
		// No ResizeObserver (an old browser): the column keeps its own height.
		vi.stubGlobal('ResizeObserver', undefined);
		const old = make({ inPage: page });
		await old.fixture.whenStable();
		expect((old.c as unknown as { fill: () => number }).fill()).toBe(0);
		vi.unstubAllGlobals();
		page.remove();
	});

	it('hides the price bar only over a family with nothing to make here', async () => {
		const { c, loaded } = make();
		await loaded();
		c.phoneStep.set(2);
		expect(c.showBar()).toBe(true);
		c.pickTab('Storage-Optimized');
		expect(c.showBar()).toBe(false);
		c.phoneStep.set(3);
		expect(c.showBar()).toBe(true);
	});

	it('compares the plan with the one before it, else the console’s, else the nearest, and swaps on Use', async () => {
		const { c, loaded } = make();
		await loaded();
		// Nothing chosen before: the nearest cheaper plan the console has a use for ($12, the console's own).
		expect(c.compared()?.slug).toBe('s-1vcpu-2gb');
		expect(c.comparePair()?.map((p) => p.slug)).toEqual(['s-1vcpu-2gb', 's-2vcpu-4gb']);
		expect(c.compareRows()).toEqual([
			['vCPU', '1', '2'],
			['RAM', '2 GB', '4 GB'],
			['Disk', '50 GB SSD', '80 GB SSD'],
			['Transfer', '4 TB', '4 TB'],
			['Hourly', '$0.018', '$0.036'],
			['Fits', 'the console (recommended)', "the shop's staging"],
		]);
		c.compareOpen.set(true);
		c.useCompared();
		expect(c.draft().size).toBe('s-1vcpu-2gb');
		expect(c.compareOpen()).toBe(false);
		// Now the plan chosen before is the other side.
		expect(c.compared()?.slug).toBe('s-2vcpu-4gb');
		c.pickPlan('s-2vcpu-4gb');
		c.pickPlan('s-2vcpu-4gb');
		expect(c.compared()?.slug).toBe('s-1vcpu-2gb');
		// The cheapest plan: nothing cheaper, so the next one up; a plan with no use known: the nearest cheaper.
		c.pickPlan('s-1vcpu-1gb');
		c.pickTab('General Purpose');
		c.pickTab('Basic');
		expect(c.draft().size).toBe('s-1vcpu-1gb');
		expect(c.compared()?.slug).toBe('g-2vcpu-8gb');
		const fresh = make();
		await fresh.loaded();
		fresh.c.patch({ size: 's-1vcpu-1gb' });
		expect(fresh.c.compared()?.slug).toBe('s-1vcpu-2gb');
		fresh.c.patch({ size: 's-2vcpu-2gb' });
		expect(fresh.c.compared()?.slug).toBe('s-1vcpu-2gb');
		fresh.c.patch({ size: 's-4vcpu-8gb' });
		expect(fresh.c.compared()?.slug).toBe('s-2vcpu-4gb');
		expect(fresh.c.compareRows().at(-1)).toEqual(['Fits', "the shop's staging", "the shop's production"]);
		const lone = make({ answer: ok({ ...CATALOG, sizes: CATALOG.sizes.slice(3, 4) }) });
		await lone.loaded();
		expect(lone.c.compared()).toBeUndefined();
		const odd = make({
			answer: ok({
				...CATALOG,
				sizes: [
					...CATALOG.sizes,
					size('s-3vcpu-6gb', 'regular', { vcpus: 3, memoryMb: 6144, priceMonthly: 30 }),
				],
				regions: [region('blr1', 'Bangalore 1', [...BASIC, 's-3vcpu-6gb'])],
			}),
		});
		await odd.loaded();
		odd.c.patch({ size: 's-4vcpu-8gb' });
		expect(odd.c.compared()?.slug).toBe('s-2vcpu-4gb');
		expect(odd.c.compareRows().at(-1)?.[1]).toBe("the shop's staging");
		odd.c.patch({ size: 's-3vcpu-6gb' });
		expect(odd.c.compareRows().at(-1)).toEqual(['Fits', "the shop's staging", '—']);
	});
});

describe('Create droplet: Create', () => {
	it('asks for the typed name, the admin password, someone to sign in and the PIN, then sends the create', async () => {
		const { c, api, router, loaded } = make();
		await loaded();
		c.toggleKey(1);
		c.addEmail(input('not an email'));
		c.addEmail(input('B@Example.test'));
		c.addEmail(input('b@example.test'));
		expect(c.emails()).toEqual(['a@b.test', 'b@example.test']);
		c.removeEmail('a@b.test');
		expect(c.confirmProblem()).toMatch(/Type staging to confirm/);
		c.typed.set('staging');
		expect(c.confirmProblem()).toMatch(/at least 12/);
		c.password.set('correct horse battery');
		c.password2.set('different');
		expect(c.confirmProblem()).toMatch(/differ/);
		c.password2.set('correct horse battery');
		c.removeEmail('b@example.test');
		expect(c.confirmProblem()).toMatch(/at least one person/);
		c.addEmail(input('b@example.test'));
		expect(c.confirmProblem()).toMatch(/PIN/);
		c.pin.set('123456');
		expect(c.confirmProblem()).toBe('');
		c.busy.set(true);
		await c.create();
		expect(api.createDroplet).not.toHaveBeenCalled();
		c.busy.set(false);
		await c.create();
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { tab: 'creating', job: 'job-1' },
			queryParamsHandling: 'merge',
		});
		expect(c.password()).toBe('');
		c.password.set('correct horse battery');
		c.password2.set('correct horse battery');
		api.createDroplet.mockRejectedValueOnce(new Error('PIN refused'));
		await c.create();
		expect(c.message()).toBe('PIN refused');
		api.createDroplet.mockRejectedValueOnce('nothing');
		await c.create();
		expect(c.message()).toBe('The console API did not answer.');
	});

	it('shows the draft’s first problem before anything else', async () => {
		const { c, loaded } = make();
		await loaded();
		c.patch({ region: 'sgp1', size: 's-8vcpu-16gb' });
		expect(c.problems().length).toBeGreaterThan(0);
		expect(c.confirmProblem()).toBe(c.problems()[0]);
	});

	it('asks nothing of DigitalOcean without a cloud slot, and works without a project or repository id', async () => {
		const none = make({ cloud: false });
		expect(none.api.doCatalog).not.toHaveBeenCalled();
		const { c, api, loaded } = make({ ids: false, projectName: null });
		await loaded();
		expect(api.doCatalog).toHaveBeenCalledWith('', '', 'do1');
		expect(c.draft().names[0]).toMatch(/^project-/);
		await vi.waitFor(() => expect(c.draft().projectId).toBe('do-proj-2'));
		c.useEnvironment('production');
		c.typed.set('production');
		c.password.set('correct horse battery');
		c.password2.set('correct horse battery');
		c.pin.set('123456');
		c.toggleKey(1);
		c.addEmail(input('a@b.test'));
		expect(c.confirmProblem()).toBe('');
		await c.create();
		expect(api.createDroplet).toHaveBeenCalledWith('', '', 'do1', expect.anything());
	});
});

describe('Create droplet: drawn', () => {
	it('draws the laptop page in DigitalOcean’s order with the Summary, and the phone’s steps with the price bar', async () => {
		const { c, fixture, loaded } = make({ render: true });
		await loaded();
		const el = fixture.nativeElement as HTMLElement;
		const titles = () => [...el.querySelectorAll('.card > .ch')].map((h) => h.childNodes[0]?.textContent?.trim());
		expect(titles()).toEqual([
			'Choose a datacenter region',
			'Choose an image',
			'Choose a Droplet Plan',
			'Volumes Block Storage',
			'Backups',
			'Authentication',
			'Networking',
			'Monitoring',
			'Additional options',
			'Quantity',
			'Give your droplet a name',
			'Finalize',
			'Summary',
		]);
		expect(el.textContent).toContain('New droplet for staging');
		c.regionsOpen.set(true);
		c.patch({ volumeGb: 100, backups: 'weekly', firstBoot: false });
		c.authTab.set('password');
		c.compareOpen.set(true);
		fixture.componentRef.setInput('step', 'confirm');
		fixture.detectChanges();
		expect(el.querySelector('.xpal')).not.toBeNull();
		expect(el.textContent).toContain('a bare server');
		expect(el.textContent).toContain('Password sign-in over SSH');
		expect(el.querySelector('[role=dialog]')).not.toBeNull();
		c.useEnvironment('tools');
		fixture.detectChanges();
		expect(el.textContent).toContain("New droplet for the Release Console's own server (tools)");
		expect(el.textContent).toContain("Attach the console's volume saha-textile-release-console-data");
		expect(el.textContent).toContain('docker/release-console/first-boot.yaml');
		expect(el.textContent).toContain('its tunnel and its updates go out through it.');
		expect(el.textContent).toContain('made here, 10 GB, $1.00/mo');
		fixture.componentRef.setInput('step', 'v5');
		fixture.detectChanges();
		expect(el.textContent).toContain('Only in datacenters that offer it');
		TestBed.inject(Viewport).phone.set(true);
		for (let s = 0; s < PHONE_STEPS.length; s++) {
			c.phoneStep.set(s);
			fixture.detectChanges();
			expect(el.querySelector('.plt')?.textContent).toContain('New droplet');
		}
		c.phoneStep.set(2);
		fixture.detectChanges();
		expect(el.textContent).toContain('Next ›');
		TestBed.inject(Viewport).phone.set(false);
	});
});
