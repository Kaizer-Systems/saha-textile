import { describe, expect, it } from 'vitest';

import {
	CONSOLE_SIZES,
	PLAN_FITS,
	continentOf,
	countWords,
	diskCards,
	diskChip,
	disksOf,
	diskType,
	groupOf,
	hourly,
	money2,
	openAt,
	openDisk,
	optionName,
	optionsOf,
	othersOf,
	placeOf,
	planCatalog,
	planView,
	ram,
	readSlug,
	regionGroups,
	regionLine,
	regionWords,
	rowWords,
	stateOf,
	summaryOption,
	timesOf,
	transfer,
	vcpuWord,
	visible,
	whyNot,
} from './do-create-plans';

import type { DoCatalog, DoRegion, DoSize } from '@saha-textile/release-console-contracts';

/** A size as DigitalOcean's `/v2/sizes` answers it (the API maps it; the family field is not used here). */
const size = (
	slug: string,
	description: string,
	price: number,
	vcpus: number,
	memoryMb: number,
	diskGb: number,
	transferTb: number,
	regions = ['sgp1', 'blr1'],
	available = true,
): DoSize => ({
	slug,
	description,
	family: 'other',
	memoryMb,
	vcpus,
	diskGb,
	transferTb,
	priceMonthly: price,
	priceHourly: price / 672,
	regions,
	available,
});
const region = (slug: string, name: string, sizes: string[], available = true): DoRegion => ({
	slug,
	name,
	available,
	sizes,
	features: [],
});

/** A small copy of what DigitalOcean answered on 6–7 Dec 2026 for this account (SGP1, BLR1 and two others). */
const SIZES: DoSize[] = [
	size('s-1vcpu-512mb-10gb', 'Basic', 4, 1, 512, 10, 0.5),
	size('s-1vcpu-1gb', 'Basic', 6, 1, 1024, 25, 1),
	size('s-1vcpu-2gb', 'Basic', 12, 1, 2048, 50, 2),
	size('s-2vcpu-4gb', 'Basic', 24, 2, 4096, 80, 4),
	size('s-1vcpu-1gb-amd', 'Basic AMD', 7, 1, 1024, 25, 1),
	size('s-1vcpu-1gb-intel', 'Basic Intel', 7, 1, 1024, 25, 1),
	size('s-1vcpu-1gb-35gb-intel', 'Basic Intel', 8, 1, 1024, 35, 1),
	size('g-2vcpu-8gb', 'General Purpose', 63, 2, 8192, 25, 4),
	size('gd-2vcpu-8gb', 'General Purpose 2x SSD', 68, 2, 8192, 50, 4),
	size('c-2', 'CPU-Optimized', 42, 2, 4096, 25, 4),
	size('c-4', 'CPU-Optimized', 84, 4, 8192, 50, 5),
	size('s5-1vcpu-1gb-30gb', 'v5 Shared', 5, 1, 1024, 30, 1),
	size('g5-2vcpu-4gb-30gb', 'v5 General Purpose', 30, 2, 4096, 30, 2),
	size('gpu-h100x1-80gb', 'H100 GPU - 1X', 2500, 20, 245760, 720, 15),
	size('s-2vcpu-2gb', 'Basic', 18, 2, 2048, 60, 3, ['sgp1', 'blr1'], false),
];
const SGP = [
	's-1vcpu-512mb-10gb',
	's-1vcpu-1gb',
	's-1vcpu-2gb',
	's-2vcpu-4gb',
	's-8vcpu-16gb',
	's-1vcpu-1gb-amd',
	's-1vcpu-1gb-intel',
	's-1vcpu-1gb-35gb-intel',
	's-8vcpu-16gb-intel',
	's-8vcpu-16gb-480gb-intel',
	'g-2vcpu-8gb',
	'gd-2vcpu-8gb',
	'g6_5-2vcpu-8gb',
	'g-4vcpu-16gb',
	'c-2',
	'c-4',
	'c-8',
	'c2-2vcpu-4gb',
	'so-2vcpu-16gb',
	'so1_5-2vcpu-16gb',
	's5-1vcpu-1gb-30gb',
];
const CATALOG: DoCatalog = {
	regions: [
		region('sgp1', 'Singapore 1', SGP),
		region('blr1', 'Bangalore 1', [...SGP, 'c-48']),
		region('lon1', 'London 1', ['c-48', 'g-2vcpu-8gb-intel']),
		region('nyc3', 'New York 3', ['c-48', 'g-2vcpu-8gb-intel', 'gd-2vcpu-8gb-intel']),
		region('sfo1', 'San Francisco 1', ['c-48'], false),
	],
	sizes: SIZES,
	images: [],
	sshKeys: [],
	vpcs: [],
	projects: [],
	missing: [],
};
const pc = planCatalog(CATALOG);
const plan = (slug: string) => pc.plans.find((p) => p.slug === slug);

describe('DigitalOcean plans: reading a size code', () => {
	it('reads the family, disk multiple, CPU, vCPU, memory and a named disk', () => {
		expect(readSlug('g6_5-2vcpu-8gb-intel')).toEqual({
			prefix: 'g6_5',
			letters: 'g',
			times: 6.5,
			vendor: 'intel',
			vcpus: 2,
			memoryMb: 8192,
			namesDisk: false,
		});
		expect(readSlug('s-1vcpu-512mb-10gb')).toMatchObject({
			prefix: 's',
			memoryMb: 512,
			namesDisk: true,
			vendor: '',
		});
		expect(readSlug('c-8')).toMatchObject({ prefix: 'c', vcpus: 8, memoryMb: null, vendor: '' });
		expect(readSlug('so1_5-2vcpu-16gb')).toMatchObject({ letters: 'so', times: 1.5 });
		expect(readSlug('xo-big')).toMatchObject({ vcpus: null, memoryMb: null, vendor: '' });
		expect(readSlug('nonsense')).toBeNull();
	});
});

describe('DigitalOcean plans: the catalog', () => {
	it("names the tabs from DigitalOcean's descriptions, in its order, leaving v5 and GPU sizes to their own pages", () => {
		expect(pc.tabs.map((t) => t.name)).toEqual(['Basic', 'General Purpose', 'CPU-Optimized', 'Storage-Optimized']);
		expect(pc.tabs[0]?.shared).toBe(true);
		expect(pc.tabs[1]?.shared).toBe(false);
		expect(plan('s5-1vcpu-1gb-30gb')).toBeUndefined();
		expect(plan('g5-2vcpu-4gb-30gb')).toBeUndefined();
		expect(plan('gpu-h100x1-80gb')).toBeUndefined();
	});

	it('places each size in its tab, CPU option and disk size, priced or not, with every region that names it', () => {
		expect(plan('s-1vcpu-1gb-amd')).toMatchObject({ tab: 'Basic', option: 'amd', disk: 's', priced: true });
		expect(plan('gd-2vcpu-8gb')).toMatchObject({ tab: 'General Purpose', disk: 'gd', priceMonthly: 68 });
		expect(plan('g6_5-2vcpu-8gb')).toMatchObject({ tab: 'General Purpose', priced: false, priceMonthly: null });
		// c-8 names no memory: CPU-Optimized gives 2 GB a vCPU (c-2, 4 GB), so 16 GB.
		expect(plan('c-8')?.memoryMb).toBe(16 * 1024);
		expect(plan('c-48')?.regions).toEqual(['blr1', 'lon1', 'nyc3', 'sfo1']);
		// A size DigitalOcean no longer offers (available false) is never priced.
		expect(plan('s-2vcpu-2gb')).toMatchObject({ priced: false });
		expect(pc.times).toMatchObject({ g: null, gd: 2, g6_5: 6.5, so1_5: 1.5 });
	});

	it('hides an older code when a twin with the same vCPU and memory names its disk (D3)', () => {
		expect(plan('s-1vcpu-1gb-intel')?.hidden).toBe(true);
		expect(plan('s-8vcpu-16gb-intel')?.hidden).toBe(true);
		expect(plan('s-1vcpu-1gb-35gb-intel')?.hidden).toBe(false);
		expect(visible(pc).some((p) => p.slug === 's-1vcpu-1gb-intel')).toBe(false);
	});

	it('names a family no size of this account describes by its slug (Storage-Optimized, or a code nobody knows)', () => {
		expect(plan('so-2vcpu-16gb')).toMatchObject({ tab: 'Storage-Optimized', shared: false, priced: false });
		const odd = planCatalog({ ...CATALOG, sizes: [], regions: [region('sgp1', 'Singapore 1', ['xo-4vcpu-16gb'])] });
		expect(odd.tabs.map((t) => t.name)).toEqual(['xo-']);
	});
});

describe('DigitalOcean plans: something DigitalOcean adds later appears by itself', () => {
	it('a new family, priced, becomes its own tab after DigitalOcean’s five, with its plans', () => {
		const later = planCatalog({
			...CATALOG,
			sizes: [...SIZES, size('do-2vcpu-8gb', 'Disk-Optimized', 70, 2, 8192, 400, 4)],
			regions: [region('sgp1', 'Singapore 1', [...SGP, 'do-2vcpu-8gb', 'do-4vcpu-16gb'])],
		});
		expect(later.tabs.map((t) => t.name)).toEqual([
			'Basic',
			'General Purpose',
			'CPU-Optimized',
			'Storage-Optimized',
			'Disk-Optimized',
		]);
		const v = planView(later, 'sgp1', 'do-2vcpu-8gb', openAt(later, 'sgp1', 'Disk-Optimized').at, 'staging');
		expect(v.rows.map((r) => [r.plan.slug, r.state, r.price])).toEqual([
			['do-2vcpu-8gb', 'ok', '$70.00'],
			['do-4vcpu-16gb', 'limit', ''],
		]);
		expect(v.tabs.find((t) => t.on)?.name).toBe('Disk-Optimized');
	});

	it('a new size in a known family, a new CPU option and a new region need no change either', () => {
		const later = planCatalog({
			...CATALOG,
			sizes: [
				...SIZES,
				size('s-3vcpu-6gb', 'Basic', 36, 3, 6144, 120, 5, ['sgp1', 'mum1']),
				size('s-2vcpu-4gb-arm', 'Basic ARM', 20, 2, 4096, 80, 4, ['sgp1']),
			],
			regions: [
				region('sgp1', 'Singapore 1', [...SGP, 's-3vcpu-6gb', 's-2vcpu-4gb-arm']),
				region('mum1', 'Mumbai 1', ['s-3vcpu-6gb']),
			],
		});
		expect(later.plans.find((p) => p.slug === 's-3vcpu-6gb')).toMatchObject({ tab: 'Basic', priced: true });
		expect(optionsOf(later, 'Basic')).toEqual(['', 'amd', 'arm', 'intel']);
		expect(optionName('arm', true)).toBe('Premium ARM');
		expect(later.plans.find((p) => p.slug === 's-2vcpu-4gb-arm')?.tab).toBe('Basic');
		expect(regionGroups(later.regions).map((g) => [g.name, g.regions.map((r) => r.slug)])).toEqual([
			['Asia', ['sgp1']],
			['Other', ['mum1']],
		]);
	});
});

describe('DigitalOcean plans: a region', () => {
	it('says whether a plan can be made there, is above the limit, or is not offered there', () => {
		const c48 = plan('c-48');
		expect(stateOf(plan('c-2') as never, 'sgp1')).toBe('ok');
		expect(stateOf(plan('c-8') as never, 'sgp1')).toBe('limit');
		expect(stateOf(c48 as never, 'sgp1')).toBe('away');
		// Regions taking new droplets only (sfo1 is not).
		expect(othersOf(pc, c48 as never, 'sgp1')).toBe(3);
		expect(whyNot(pc, c48 as never, 'sgp1')).toBe('Unavailable in SGP1 · Available in 3 other regions');
		expect(whyNot(pc, plan('gd-2vcpu-8gb-intel') as never, 'sgp1')).toBe(
			'Unavailable in SGP1 · Available in 1 other region',
		);
		expect(stateOf(plan('g-2vcpu-8gb-intel') as never, 'lon1')).toBe('limit');
		expect(whyNot(pc, plan('c-8') as never, 'sgp1')).toBe("above this account's limit");
	});

	it('words a plan row as DigitalOcean does', () => {
		expect(rowWords(pc, plan('s-1vcpu-512mb-10gb') as never, 'sgp1')).toEqual({
			price: '$4.00',
			title: '',
			sub: '1 vCPU · 512 MB RAM · 10 GB SSD · 500 GB Transfer',
		});
		expect(rowWords(pc, plan('s-2vcpu-4gb') as never, 'sgp1').sub).toBe(
			'2 vCPU · 4 GB RAM · 80 GB SSD · 4 TB Transfer',
		);
		expect(rowWords(pc, plan('c-8') as never, 'sgp1')).toEqual({
			price: '',
			title: '8 Intel vCPU · 16 GB RAM',
			sub: "c-8 · above this account's limit",
		});
		const bare = planCatalog({
			...CATALOG,
			sizes: [],
			regions: [region('sgp1', 'Singapore 1', ['c-8', 'xo-big'])],
		});
		expect(rowWords(bare, bare.plans.find((p) => p.slug === 'c-8') as never, 'sgp1').title).toBe('8 Intel vCPU');
		expect(rowWords(bare, bare.plans.find((p) => p.slug === 'xo-big') as never, 'sgp1').title).toBe('? Intel vCPU');
	});

	it('opens a tab on its first CPU option and disk size with a plan to make, and that plan', () => {
		expect(openAt(pc, 'sgp1', 'Basic')).toEqual({
			at: { tab: 'Basic', option: '', disk: 's' },
			slug: 's-1vcpu-512mb-10gb',
		});
		expect(openAt(pc, 'sgp1', 'Basic', 'amd').slug).toBe('s-1vcpu-1gb-amd');
		// Nothing to make: the first group the region names, no plan.
		expect(openAt(pc, 'sgp1', 'Storage-Optimized')).toEqual({
			at: { tab: 'Storage-Optimized', option: '', disk: 'so' },
			slug: null,
		});
		// Premium Intel General Purpose: offered elsewhere only.
		expect(openAt(pc, 'sgp1', 'General Purpose', 'intel')).toEqual({
			at: { tab: 'General Purpose', option: 'intel', disk: 'g' },
			slug: null,
		});
		expect(openAt(pc, 'sgp1', 'Nothing')).toEqual({ at: { tab: 'Nothing', option: '', disk: '' }, slug: null });
		expect(openAt(pc, 'sgp1', 'Nothing', 'amd').at.option).toBe('amd');
	});

	it('opens a disk size on the twin of the chosen plan, or its first plan to make', () => {
		const at = { tab: 'General Purpose', option: '', disk: 'gd' };
		expect(openDisk(pc, 'sgp1', at, plan('g-2vcpu-8gb'))).toBe('gd-2vcpu-8gb');
		expect(openDisk(pc, 'sgp1', at, plan('g-4vcpu-16gb'))).toBe('gd-2vcpu-8gb');
		expect(openDisk(pc, 'sgp1', { ...at, disk: 'g6_5' }, undefined)).toBeNull();
		expect(placeOf(pc, 'gd-2vcpu-8gb')).toEqual(at);
		expect(placeOf(pc, 'nope')).toBeNull();
	});
});

describe('DigitalOcean plans: disk sizes', () => {
	it('orders a tab’s disk sizes by their multiple, the plain one first', () => {
		expect(disksOf(pc, 'General Purpose', '')).toEqual(['g', 'gd', 'g6_5']);
		expect(disksOf(pc, 'CPU-Optimized', '')).toEqual(['c', 'c2']);
		expect(timesOf(pc, 'General Purpose', '', 'g')).toBe(1);
		expect(timesOf(pc, 'General Purpose', '', 'g6_5')).toBe(6.5);
		// Two disk codes neither code nor description names: the shorter is 1×, the other is unknown.
		const two = planCatalog({
			...CATALOG,
			sizes: [],
			regions: [region('sgp1', 'S 1', ['zz-2vcpu-4gb', 'zzq-2vcpu-4gb'])],
		});
		expect(two.tabs.map((t) => t.name)).toEqual(['zz-', 'zzq-']);
		const mixed = planCatalog({
			...CATALOG,
			sizes: [size('zz-2vcpu-4gb', 'Zed', 10, 2, 4096, 25, 1), size('zzq-2vcpu-4gb', 'Zed', 12, 2, 4096, 50, 1)],
			regions: [region('sgp1', 'S 1', ['zz-2vcpu-4gb', 'zzq-2vcpu-4gb', 'zzq-4vcpu-8gb'])],
		});
		expect(disksOf(mixed, 'Zed', '')).toEqual(['zz', 'zzq']);
		// Codes of one length: the first by name is the plain one; unknown multiples keep their name order.
		const many = planCatalog({
			...CATALOG,
			sizes: ['zz', 'zq', 'zzr', 'zzq'].map((p) => size(`${p}-2vcpu-4gb`, 'Zed', 10, 2, 4096, 25, 1)),
			regions: [],
		});
		expect(disksOf(many, 'Zed', '')).toEqual(['zq', 'zz', 'zzq', 'zzr']);
		expect(timesOf(mixed, 'Zed', '', 'zzq')).toBeNull();
		const cards = diskCards(mixed, 'sgp1', { tab: 'Zed', option: '', disk: 'zz' }, mixed.plans[0]);
		expect(cards.map((c) => c.title)).toEqual(['1× SSD (25 GB)', 'zzq- SSD (50 GB)']);
	});

	it('draws a card per disk size: included, what it adds, or why it is dimmed; nothing for a single size', () => {
		const at = { tab: 'General Purpose', option: '', disk: 'g' };
		const cards = diskCards(pc, 'sgp1', at, plan('g-2vcpu-8gb'));
		expect(cards.map((c) => [c.title, c.sub, c.ok, c.limit])).toEqual([
			['1× SSD (25 GB)', 'Included', true, false],
			['2× SSD (50 GB)', '+$5.00 / month', true, false],
			['6.5× SSD', "g6_5-2vcpu-8gb · above this account's limit", false, true],
		]);
		expect(cards.map(diskChip)).toEqual(['1×', '2× +$5', '6.5×']);
		// No twin for 4 vCPU in the other disk sizes: only its own card.
		expect(diskCards(pc, 'sgp1', at, plan('g-4vcpu-16gb')).map((c) => c.disk)).toEqual(['g']);
		expect(diskCards(pc, 'sgp1', { tab: 'Basic', option: '', disk: 's' }, plan('s-1vcpu-1gb'))).toEqual([]);
		// The plain size above the limit: the others say their whole price.
		const odd = planCatalog({
			...CATALOG,
			sizes: [size('gd-2vcpu-8gb', 'General Purpose 2x SSD', 68.5, 2, 8192, 50, 4)],
			regions: [region('sgp1', 'S 1', ['g-2vcpu-8gb', 'gd-2vcpu-8gb'])],
		});
		const oddCards = diskCards(odd, 'sgp1', { tab: 'General Purpose', option: '', disk: 'gd' }, odd.plans[1]);
		expect(oddCards.map((c) => c.sub)).toEqual(["g-2vcpu-8gb · above this account's limit", '$68.50 / month']);
		expect(diskChip({ ...oddCards[1], sub: '+$2.50 / month' } as never)).toBe('2× +$2.50');
		expect(diskChip({ ...oddCards[1], sub: '+$1,005.00 / month' } as never)).toBe('2× +$1005');
		expect(diskChip({ ...oddCards[1], ok: false } as never)).toBe('2×');
		expect(diskChip({ ...oddCards[1], title: '2× NVMe SSD (50 GB)' } as never)).toBe('2×');
	});
});

describe('DigitalOcean plans: the view', () => {
	it('draws a tab for one region: CPU options (dimmed where the region lacks one), rows, disk sizes, notes', () => {
		const v = planView(pc, 'sgp1', 'g-2vcpu-8gb', { tab: 'General Purpose', option: '', disk: 'g' }, 'staging');
		expect(v.region).toBe('SGP1');
		expect(v.shared).toBe(false);
		expect(v.diskType).toBe('SSD');
		expect(v.options).toEqual([
			{ key: '', name: 'Regular Intel', sub: 'Disk type: SSD', on: true, off: false },
			{
				key: 'intel',
				name: 'Premium Intel',
				sub: 'Disk type: NVMe SSD · not available in SGP1',
				on: false,
				off: true,
			},
		]);
		expect(v.rows.map((r) => [r.plan.slug, r.state, r.on])).toEqual([
			['g-2vcpu-8gb', 'ok', true],
			['g-4vcpu-16gb', 'limit', false],
		]);
		expect(v.disks.map((d) => [d.disk, d.on])).toEqual([
			['g', true],
			['gd', false],
			['g6_5', false],
		]);
		expect(v.none).toBe(false);
		expect(v.limited).toBe(true);
		// Every plan of 2× can be made; only a disk size is above the limit.
		const gd = planView(pc, 'sgp1', 'gd-2vcpu-8gb', { tab: 'General Purpose', option: '', disk: 'gd' }, 'staging');
		expect(gd.rows.map((r) => r.state)).toEqual(['ok']);
		expect(gd.limited).toBe(true);
	});

	it('marks the agreed plan of the environment and what each plan fits', () => {
		const v = planView(pc, 'sgp1', 's-2vcpu-4gb', { tab: 'Basic', option: '', disk: 's' }, 'staging');
		expect(v.rows.find((r) => r.envPlan)?.plan.slug).toBe('s-2vcpu-4gb');
		expect(v.rows.find((r) => r.plan.slug === CONSOLE_SIZES.recommended)?.fit).toEqual(
			PLAN_FITS[CONSOLE_SIZES.recommended],
		);
		expect(
			planView(pc, 'sgp1', 'x', { tab: 'Basic', option: '', disk: 's' }, 'qa').rows.some((r) => r.envPlan),
		).toBe(false);
	});

	it('says when no plan of a tab can be made here (D4), and when nothing is above the limit', () => {
		const st = planView(pc, 'sgp1', 's-2vcpu-4gb', openAt(pc, 'sgp1', 'Storage-Optimized').at, 'staging');
		expect(st.none).toBe(true);
		expect(st.rows.every((r) => r.state === 'limit')).toBe(true);
		const amd = planView(pc, 'sgp1', 's-1vcpu-1gb-amd', { tab: 'Basic', option: 'amd', disk: 's' }, 'staging');
		expect(amd.limited).toBe(false);
		const lost = planView(pc, 'sgp1', 'x', { tab: 'Gone', option: '', disk: '' }, 'staging');
		expect(lost.shared).toBe(false);
		expect(lost.rows).toEqual([]);
		expect(groupOf(pc, { tab: 'Gone', option: '', disk: '' })).toEqual([]);
	});
});

describe('DigitalOcean plans: words', () => {
	it('writes money, memory, transfer, CPU and disk the way DigitalOcean does', () => {
		expect(money2(1234.5)).toBe('$1,234.50');
		expect(hourly(0.0357)).toBe('$0.036');
		expect(hourly(null)).toBe('');
		expect(ram(512)).toBe('512 MB');
		expect(ram(1536)).toBe('1.5 GB');
		expect(transfer(0.5)).toBe('500 GB');
		expect(transfer(1)).toBe('1000 GB');
		expect(transfer(2)).toBe('2 TB');
		expect(diskType('')).toBe('SSD');
		expect(diskType('amd')).toBe('NVMe SSD');
		expect(optionName('', true)).toBe('Regular');
		expect(optionName('', false)).toBe('Regular Intel');
		expect(optionName('intel', false)).toBe('Premium Intel');
		expect(summaryOption('')).toBe('Regular');
		expect(summaryOption('amd')).toBe('Premium AMD');
		expect(vcpuWord({ option: '', shared: true })).toBe('vCPU');
		expect(vcpuWord({ option: '', shared: false })).toBe('Intel vCPU');
		expect(vcpuWord({ option: 'amd', shared: true })).toBe('AMD vCPU');
		expect(countWords(6)).toBe('six');
		expect(countWords(13)).toBe('13');
	});

	it('names regions as DigitalOcean lists them, grouped by continent', () => {
		expect(regionWords({ name: 'Singapore 1', slug: 'sgp1' })).toEqual({ city: 'Singapore', dc: '1', up: 'SGP1' });
		expect(regionWords({ name: 'Somewhere', slug: 'xyz' })).toEqual({ city: 'Somewhere', dc: '', up: 'XYZ' });
		expect(regionLine({ name: 'Bangalore 1', slug: 'blr1' })).toBe('Bangalore · Datacenter 1 · BLR1');
		expect(regionLine({ name: 'Somewhere', slug: 'xyz' })).toBe('Somewhere · XYZ');
		expect(continentOf('nyc3')).toBe('North America');
		expect(continentOf('fra1')).toBe('Europe');
		expect(continentOf('syd1')).toBe('Australia');
		expect(continentOf('mum1')).toBe('Other');
		expect(regionGroups(CATALOG.regions).map((g) => g.name)).toEqual(['North America', 'Europe', 'Asia']);
	});
});
