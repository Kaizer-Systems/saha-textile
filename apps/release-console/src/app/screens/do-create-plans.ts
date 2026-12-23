import {
	type DoCatalog,
	type DoRegion,
	RUN_SIZES,
	SERVER_SIZES,
	sizeFamily,
} from '@saha-textile/release-console-contracts';

/**
 * DigitalOcean's plan picker, read live (DO plans brief, laptop + phone, approved 7 Dec 2026, D1–D4 all A).
 * Every plan, price, tab, CPU option, disk size and region comes from the catalog the console reads with its
 * DigitalOcean key when the page opens: the priced sizes (`GET /v2/sizes`, only those this account may create)
 * and every region's own size list (`GET /v2/regions`, which also names the sizes above the account's limit).
 * A size is placed by rules on its slug and description, so a size or a whole family DigitalOcean adds later
 * appears by itself.
 */

/**
 * DigitalOcean's names for its plan families, by slug prefix. Used only when `/v2/sizes` has no size of that
 * prefix to read the name from its description: a family wholly above this account's limit (Storage-Optimized
 * today). Any other prefix is named by its own description, or by its slug when DigitalOcean gives neither.
 */
const FAMILY_NAMES: Record<string, string> = {
	s: 'Basic',
	g: 'General Purpose',
	gd: 'General Purpose',
	c: 'CPU-Optimized',
	m: 'Memory-Optimized',
	so: 'Storage-Optimized',
};
/** DigitalOcean's own tab order; a family it adds later follows them. */
const TAB_ORDER = ['Basic', 'General Purpose', 'CPU-Optimized', 'Memory-Optimized', 'Storage-Optimized'];
/** DigitalOcean's dedicated plans without a CPU suffix run on Intel: its page calls them Regular Intel. */
const DEDICATED_CPU = 'intel';
/** Where DigitalOcean takes a request for a higher limit (docs: platform/teams/how-to/view-resource-limits). */
export const LIMIT_URL = 'https://cloud.digitalocean.com/limits';
/** Where DigitalOcean keeps the account's SSH keys (Settings › Security). */
export const SSH_KEYS_URL = 'https://cloud.digitalocean.com/account/security';
/** The two regions the owner uses (6 Dec, msg 43: servers in BLR1, Spaces in SGP1): the phone's one-tap switch. */
export const OUR_REGIONS = ['sgp1', 'blr1'];
/** The console's own server (owner, 6 Dec, msg 43): it starts on the $6 droplet and moves to $12 later. */
export const CONSOLE_SIZES = { minimum: 's-1vcpu-1gb', recommended: 's-1vcpu-2gb' } as const;

/** What a plan is for, by its slug: the phone's chip under a plan and the Compare sheet's last row. */
export interface PlanFit {
	tone: string;
	chip: string;
	words: string;
}
export const PLAN_FITS: Record<string, PlanFit> = {
	[CONSOLE_SIZES.minimum]: { tone: 'm', chip: 'console · minimum', words: 'the console (minimum)' },
	[CONSOLE_SIZES.recommended]: { tone: 'g', chip: 'console · recommended', words: 'the console (recommended)' },
	[SERVER_SIZES['staging'] as string]: { tone: 'v', chip: 'shop · staging', words: "the shop's staging" },
	// SC1: production is made at staging's size and runs at this one, resized CPU and RAM only.
	[RUN_SIZES['production'] as string]: { tone: 'v', chip: 'shop · production', words: "the shop's production" },
};

/** A size code read apart: `g6_5-2vcpu-8gb-intel` is family `g`, 6.5× disk, 2 vCPU, 8 GB, Intel. */
export interface SlugParts {
	prefix: string;
	letters: string;
	/** The disk multiple the prefix carries (`6_5` → 6.5), or null. */
	times: number | null;
	/** The CPU suffix (`amd`, `intel`), or ''. */
	vendor: string;
	vcpus: number | null;
	memoryMb: number | null;
	/** The code names its disk too (`s-1vcpu-1gb-35gb-intel`). */
	namesDisk: boolean;
}

export function readSlug(slug: string): SlugParts | null {
	const m = /^([a-z]+)(\d+(?:_\d+)?)?-(.+)$/.exec(slug);
	if (!m) return null;
	const [, letters = '', num, rest = ''] = m;
	const parts = rest.split('-');
	const last = parts[parts.length - 1] as string;
	const cpu = /(?:^|-)(\d+)vcpu(?=-|$)/.exec(rest) ?? /^(\d+)(?=-|$)/.exec(rest);
	const amounts = [...rest.matchAll(/(?:^|-)(\d+)(gb|mb)(?=-|$)/g)].map(
		(a) => Number(a[1]) * (a[2] === 'gb' ? 1024 : 1),
	);
	return {
		prefix: letters + (num ?? ''),
		letters,
		times: num ? Number(num.replace('_', '.')) : null,
		vendor: parts.length > 1 && /^[a-z]+$/.test(last) ? last : '',
		vcpus: cpu ? Number(cpu[1]) : null,
		memoryMb: amounts[0] ?? null,
		namesDisk: amounts.length > 1,
	};
}

/** One plan, priced or not, with every region whose list names it. */
export interface Plan {
	slug: string;
	tab: string;
	shared: boolean;
	/** The CPU suffix: '' (Regular), `amd`, `intel` … */
	option: string;
	/** The slug prefix that sets the disk (`g`, `gd`, `g6_5`). */
	disk: string;
	vcpus: number | null;
	memoryMb: number | null;
	diskGb: number | null;
	transferTb: number | null;
	priceMonthly: number | null;
	priceHourly: number | null;
	regions: string[];
	/** In `/v2/sizes` and available: this account may create it. */
	priced: boolean;
	/** An older twin DigitalOcean's page hides (D3: the same vCPU and memory as a size that names its disk). */
	hidden: boolean;
}
export interface PlanTab {
	name: string;
	shared: boolean;
}
export interface PlanCatalog {
	plans: Plan[];
	tabs: PlanTab[];
	regions: DoRegion[];
	/** A disk prefix's multiple (`gd` → 2, from its description "2x SSD"), or null when nothing says. */
	times: Record<string, number | null>;
}

const vendorWord = (v: string): string => (v.length <= 3 ? v.toUpperCase() : v[0]?.toUpperCase() + v.slice(1));
/** A description without its CPU and disk words: "General Purpose 2x SSD" → "General Purpose". */
function familyWords(description: string, vendor: string): string {
	let d = description.replace(/\s*\b\d+(?:\.\d+)?x SSD\b/i, '');
	if (vendor) d = d.replace(new RegExp(`\\s*\\b${vendor}\\b`, 'i'), '');
	return d.trim();
}
/** The build-your-own sizes (v5) and GPU droplets have their own pages; this one leaves them out. */
function leftOut(slug: string, letters: string, description: string): boolean {
	const family = sizeFamily(slug);
	return (
		letters === 'gpu' ||
		family === 'gpu' ||
		family === 'v5shared' ||
		family === 'v5general' ||
		/\bGPU\b/i.test(description) ||
		/^v\d+\b/i.test(description)
	);
}

/** Every plan DigitalOcean names anywhere, placed in its tab, CPU option and disk size. */
export function planCatalog(c: DoCatalog): PlanCatalog {
	const priced = new Map(c.sizes.map((s) => [s.slug, s]));
	const slugs = [...new Set([...c.sizes.map((s) => s.slug), ...c.regions.flatMap((r) => r.sizes)])];
	// Names and disk multiples from the descriptions of the sizes this account may create.
	const byPrefix = new Map<string, string>();
	const byLetters = new Map<string, string>();
	const descTimes = new Map<string, number>();
	for (const s of c.sizes) {
		const p = readSlug(s.slug);
		if (!p || !s.description || leftOut(s.slug, p.letters, s.description)) continue;
		const name = familyWords(s.description, p.vendor);
		if (!byPrefix.has(p.prefix)) byPrefix.set(p.prefix, name);
		if (!byLetters.has(p.letters)) byLetters.set(p.letters, name);
		const x = /(\d+(?:\.\d+)?)x SSD\b/i.exec(s.description);
		if (x) descTimes.set(p.prefix, Number(x[1]));
	}
	const out: Plan[] = [];
	for (const slug of slugs) {
		const p = readSlug(slug);
		const size = priced.get(slug);
		if (!p || leftOut(slug, p.letters, size?.description ?? byPrefix.get(p.prefix) ?? '')) continue;
		const tab = byPrefix.get(p.prefix) ?? byLetters.get(p.letters) ?? FAMILY_NAMES[p.letters] ?? `${p.letters}-`;
		const regions = c.regions.filter((r) => r.sizes.includes(slug)).map((r) => r.slug);
		for (const r of size?.regions ?? []) if (!regions.includes(r)) regions.push(r);
		out.push({
			slug,
			tab,
			shared: /^Basic\b/i.test(tab),
			option: p.vendor,
			disk: p.prefix,
			vcpus: size?.vcpus ?? p.vcpus,
			memoryMb: size?.memoryMb ?? p.memoryMb,
			diskGb: size?.diskGb ?? null,
			transferTb: size?.transferTb ?? null,
			priceMonthly: size?.priceMonthly ?? null,
			priceHourly: size?.priceHourly ?? null,
			regions,
			priced: !!size?.available,
			hidden: false,
		});
	}
	// A code without its memory (`c-8`): the memory per vCPU of a priced plan of the same prefix (the same CPU
	// option first), as DigitalOcean sizes a family by one memory-per-vCPU ratio.
	const ratioOf = (plan: Plan) =>
		[...out]
			.filter((o) => o.priced && o.disk === plan.disk && o.vcpus && o.memoryMb)
			.sort((a, b) => Number(b.option === plan.option) - Number(a.option === plan.option))[0];
	for (const plan of out)
		if (plan.memoryMb === null && plan.vcpus !== null) {
			const like = ratioOf(plan);
			if (like) plan.memoryMb = ((like.memoryMb as number) / (like.vcpus as number)) * plan.vcpus;
		}
	// D3: an older code is hidden when a twin with the same vCPU and memory names its disk.
	for (const plan of out) {
		if (readSlug(plan.slug)?.namesDisk) continue;
		plan.hidden = out.some(
			(o) =>
				o !== plan &&
				o.tab === plan.tab &&
				o.option === plan.option &&
				o.disk === plan.disk &&
				o.vcpus === plan.vcpus &&
				o.memoryMb === plan.memoryMb &&
				!!readSlug(o.slug)?.namesDisk,
		);
	}
	// DigitalOcean's order: by vCPU, then memory, then disk.
	const keyOf = (p: Plan) => [p.vcpus ?? 0, p.memoryMb ?? 0, p.diskGb ?? 0];
	out.sort((a, b) => {
		const [x, y] = [keyOf(a), keyOf(b)];
		const i = x.findIndex((n, k) => n !== y[k]);
		return i < 0 ? a.slug.localeCompare(b.slug) : (x[i] as number) - (y[i] as number);
	});
	const rank = (n: string) => TAB_ORDER.indexOf(n) + 1 || TAB_ORDER.length + 1;
	const tabs = [...new Set(out.map((p) => p.tab))]
		.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
		.map((name) => ({ name, shared: /^Basic\b/i.test(name) }));
	const times: Record<string, number | null> = {};
	for (const plan of out) times[plan.disk] = readSlug(plan.slug)?.times ?? descTimes.get(plan.disk) ?? null;
	return { plans: out, tabs, regions: c.regions, times };
}

/** Where a plan stands in a region: may be made, above the account's limit, or not offered there. */
export type PlanState = 'ok' | 'limit' | 'away';
export function stateOf(p: Plan, region: string): PlanState {
	if (!p.regions.includes(region)) return 'away';
	return p.priced ? 'ok' : 'limit';
}
/** How many other regions offer a plan (taking new droplets). */
export function othersOf(pc: PlanCatalog, p: Plan, region: string): number {
	return pc.regions.filter((r) => r.available && r.slug !== region && r.sizes.includes(p.slug)).length;
}

/** The tab, CPU option and disk size on view. */
export interface PlanAt {
	tab: string;
	option: string;
	disk: string;
}
export const visible = (pc: PlanCatalog): Plan[] => pc.plans.filter((p) => !p.hidden);
const inTab = (pc: PlanCatalog, tab: string) => visible(pc).filter((p) => p.tab === tab);
export function optionsOf(pc: PlanCatalog, tab: string): string[] {
	return [...new Set(inTab(pc, tab).map((p) => p.option))].sort((a, b) =>
		a === '' ? -1 : b === '' ? 1 : a.localeCompare(b),
	);
}
/** A tab's disk sizes for one CPU option, the smallest first (`g`, `gd`, `g6_5`). */
export function disksOf(pc: PlanCatalog, tab: string, option: string): string[] {
	const list = [
		...new Set(
			inTab(pc, tab)
				.filter((p) => p.option === option)
				.map((p) => p.disk),
		),
	];
	const known = (d: string) => pc.times[d] ?? (d === shortest(list) ? 1 : Number.POSITIVE_INFINITY);
	return list.sort((a, b) => known(a) - known(b) || a.localeCompare(b));
}
const shortest = (list: string[]): string =>
	[...list].sort((a, b) => a.length - b.length || a.localeCompare(b))[0] as string;
/** A disk size's multiple, the smallest of its tab counting as 1× when its code and description say nothing. */
export function timesOf(pc: PlanCatalog, tab: string, option: string, disk: string): number | null {
	return pc.times[disk] ?? (disk === shortest(disksOf(pc, tab, option)) ? 1 : null);
}
export function groupOf(pc: PlanCatalog, at: PlanAt): Plan[] {
	return inTab(pc, at.tab).filter((p) => p.option === at.option && p.disk === at.disk);
}
export function placeOf(pc: PlanCatalog, slug: string): PlanAt | null {
	const p = pc.plans.find((x) => x.slug === slug);
	return p ? { tab: p.tab, option: p.option, disk: p.disk } : null;
}
const firstOk = (list: Plan[], region: string) => list.find((p) => stateOf(p, region) === 'ok');

/** Opening a tab (or one of its CPU options): the first CPU option and disk size with a plan to make, and that plan. */
export function openAt(
	pc: PlanCatalog,
	region: string,
	tab: string,
	option?: string,
): { at: PlanAt; slug: string | null } {
	const options = option === undefined ? optionsOf(pc, tab) : [option];
	const pairs = options.flatMap((o) => disksOf(pc, tab, o).map((d) => ({ tab, option: o, disk: d })));
	const best = pairs.find((at) => firstOk(groupOf(pc, at), region)) ??
		pairs.find((at) => groupOf(pc, at).some((p) => stateOf(p, region) !== 'away')) ??
		pairs[0] ?? { tab, option: option ?? '', disk: '' };
	return { at: best, slug: firstOk(groupOf(pc, best), region)?.slug ?? null };
}
/** Choosing a disk size: the chosen plan's twin there (same vCPU and memory) when it can be made. */
export function openDisk(pc: PlanCatalog, region: string, at: PlanAt, ref: Plan | undefined): string | null {
	const group = groupOf(pc, at);
	const twin = group.find((p) => p.vcpus === ref?.vcpus && p.memoryMb === ref?.memoryMb);
	return (twin && stateOf(twin, region) === 'ok' ? twin : firstOk(group, region))?.slug ?? null;
}

// ---------- words, as DigitalOcean's page writes them ----------
export const money2 = (n: number): string =>
	`$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const hourly = (n: number | null): string => (n === null ? '' : `$${n.toFixed(3)}`);
export const ram = (mb: number): string => (mb < 1024 ? `${mb} MB` : `${+(mb / 1024).toFixed(1)} GB`);
/** DigitalOcean writes transfer under 2 TB in GB (500 GB, 1000 GB), then in TB. */
export const transfer = (tb: number): string => (tb < 2 ? `${Math.round(tb * 1000)} GB` : `${tb} TB`);
export const diskType = (option: string): string => (option ? 'NVMe SSD' : 'SSD');
export function optionName(option: string, shared: boolean): string {
	if (option) return `Premium ${vendorWord(option)}`;
	return shared ? 'Regular' : `Regular ${vendorWord(DEDICATED_CPU)}`;
}
/** The Summary's CPU option: DigitalOcean's page says Regular for every plan without a CPU suffix. */
export const summaryOption = (option: string): string => (option ? `Premium ${vendorWord(option)}` : 'Regular');
export function vcpuWord(p: Pick<Plan, 'option' | 'shared'>): string {
	const v = p.option || (p.shared ? '' : DEDICATED_CPU);
	return v ? `${vendorWord(v)} vCPU` : 'vCPU';
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The region in DigitalOcean's words: "Singapore 1" → Singapore, datacenter 1. */
export function regionWords(r: Pick<DoRegion, 'name' | 'slug'>): { city: string; dc: string; up: string } {
	const m = /^(.*?)\s*(\d+)$/.exec(r.name);
	return { city: m ? (m[1] as string) : r.name, dc: m ? (m[2] as string) : '', up: r.slug.toUpperCase() };
}
export function regionLine(r: Pick<DoRegion, 'name' | 'slug'>): string {
	const w = regionWords(r);
	return `${w.city}${w.dc ? ` · Datacenter ${w.dc}` : ''} · ${w.up}`;
}
/** The continent a region's city is on, for the grouped list (by the city code in its slug). */
const CONTINENTS: Array<[string, string[]]> = [
	['North America', ['nyc', 'sfo', 'tor', 'atl', 'ric', 'mkc', 'mem']],
	['Europe', ['lon', 'ams', 'fra']],
	['Asia', ['sgp', 'blr']],
	['Australia', ['syd']],
];
export function continentOf(slug: string): string {
	const city = slug.replace(/\d+$/, '');
	return CONTINENTS.find(([, cities]) => cities.includes(city))?.[0] ?? 'Other';
}
/** The regions taking new droplets, grouped by continent in DigitalOcean's order; a new city goes under Other. */
export function regionGroups(regions: DoRegion[]): Array<{ name: string; regions: DoRegion[] }> {
	const names = [...CONTINENTS.map(([n]) => n), 'Other'];
	return names
		.map((name) => ({ name, regions: regions.filter((r) => r.available && continentOf(r.slug) === name) }))
		.filter((g) => g.regions.length > 0);
}

/** A plan row's words (laptop): its price and sizes, or why it is dimmed. */
export function rowWords(pc: PlanCatalog, p: Plan, region: string): { price: string; title: string; sub: string } {
	const state = stateOf(p, region);
	const size = `${p.vcpus ?? '?'} ${vcpuWord(p)}${p.memoryMb !== null ? ` · ${ram(p.memoryMb)} RAM` : ''}`;
	if (state === 'ok')
		return {
			price: money2(p.priceMonthly as number),
			title: '',
			sub: `${size} · ${p.diskGb} GB ${diskType(p.option)} · ${transfer(p.transferTb as number)} Transfer`,
		};
	return { price: '', title: size, sub: `${p.slug} · ${whyNot(pc, p, region)}` };
}
/** Why a plan cannot be chosen here, in DigitalOcean's words. */
export function whyNot(pc: PlanCatalog, p: Plan, region: string): string {
	if (stateOf(p, region) === 'limit') return "above this account's limit";
	const n = othersOf(pc, p, region);
	return `Unavailable in ${region.toUpperCase()} · Available in ${plural(n, 'other region', 'other regions')}`;
}

/** One disk-size card: its twin of the reference plan, and what it adds to the price. */
export interface DiskCard {
	disk: string;
	title: string;
	sub: string;
	ok: boolean;
	slug: string;
	limit: boolean;
}
export function diskCards(pc: PlanCatalog, region: string, at: PlanAt, ref: Plan | undefined): DiskCard[] {
	const disks = disksOf(pc, at.tab, at.option);
	if (disks.length < 2) return [];
	const twins = disks.map((d) => ({
		d,
		twin: groupOf(pc, { ...at, disk: d }).find((p) => p.vcpus === ref?.vcpus && p.memoryMb === ref?.memoryMb),
	}));
	const base = twins[0]?.twin;
	const basePrice = base && stateOf(base, region) === 'ok' ? (base.priceMonthly as number) : null;
	const out: DiskCard[] = [];
	for (const { d, twin } of twins) {
		if (!twin) continue;
		const times = timesOf(pc, at.tab, at.option, d);
		const title = `${times === null ? `${d}-` : `${times}×`} ${diskType(at.option)}${twin.diskGb ? ` (${twin.diskGb} GB)` : ''}`;
		const state = stateOf(twin, region);
		const price = twin.priceMonthly as number;
		const sub =
			state !== 'ok'
				? `${twin.slug} · ${whyNot(pc, twin, region)}`
				: twin === base
					? 'Included'
					: basePrice === null
						? `${money2(price)} / month`
						: `+${money2(price - basePrice)} / month`;
		out.push({ disk: d, title, sub, ok: state === 'ok', slug: twin.slug, limit: state === 'limit' });
	}
	return out;
}

/** The phone's words for a disk size: "1×", "2× +$5". */
export function diskChip(card: DiskCard): string {
	const short = card.title.replace(/ (NVMe )?SSD.*$/, '');
	const plus = /^\+\$([\d,]+(?:\.\d+)?)/.exec(card.sub);
	if (!card.ok || !plus) return short;
	const n = Number((plus[1] as string).replace(/,/g, ''));
	return `${short} +$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** A small count in words ("six"), larger ones in digits. */
export const countWords = (n: number): string => WORDS[n] ?? String(n);

/** One plan row, laptop and phone. */
export interface PlanRow {
	plan: Plan;
	state: PlanState;
	on: boolean;
	/** "$24.00" for a plan that can be made, else ''. */
	price: string;
	/** "8 vCPU · 16 GB RAM" for a dimmed plan, else ''. */
	title: string;
	sub: string;
	/** The environment's agreed plan ("staging plan"). */
	envPlan: boolean;
	fit: PlanFit | undefined;
}
/** Everything the plan card draws for one region, tab, CPU option and disk size. */
export interface PlanView {
	region: string;
	tab: string;
	shared: boolean;
	diskType: string;
	tabs: Array<PlanTab & { on: boolean }>;
	options: Array<{ key: string; name: string; sub: string; on: boolean; off: boolean }>;
	rows: PlanRow[];
	disks: Array<DiskCard & { on: boolean }>;
	/** No plan of the tab can be made with this account in this region (D4). */
	none: boolean;
	/** Some plan or disk size here is above the account's limit (D1's note). */
	limited: boolean;
}
/** `envSize`: the plan marked as the environment's (a layout server's own plan, from its layout). */
export function planView(
	pc: PlanCatalog,
	region: string,
	chosen: string,
	at: PlanAt,
	environment: string,
	envSize = SERVER_SIZES[environment],
): PlanView {
	const up = region.toUpperCase();
	const tab = pc.tabs.find((t) => t.name === at.tab);
	const shared = !!tab?.shared;
	const options = optionsOf(pc, at.tab).map((key) => {
		const off = !inTab(pc, at.tab).some((p) => p.option === key && p.regions.includes(region));
		return {
			key,
			name: optionName(key, shared),
			sub: `Disk type: ${diskType(key)}${off ? ` · not available in ${up}` : ''}`,
			on: key === at.option,
			off,
		};
	});
	const rows = groupOf(pc, at).map((plan) => {
		const w = rowWords(pc, plan, region);
		return {
			plan,
			state: stateOf(plan, region),
			on: plan.slug === chosen,
			price: w.price,
			title: w.title,
			sub: w.sub,
			envPlan: plan.slug === envSize,
			fit: PLAN_FITS[plan.slug],
		};
	});
	const group = groupOf(pc, at);
	const ref = group.find((p) => p.slug === chosen) ?? group[0];
	const disks = diskCards(pc, region, at, ref).map((d) => ({ ...d, on: d.disk === at.disk }));
	return {
		region: up,
		tab: at.tab,
		shared,
		diskType: diskType(at.option),
		tabs: pc.tabs.map((t) => ({ ...t, on: t.name === at.tab })),
		options,
		rows,
		disks,
		none: !inTab(pc, at.tab).some((p) => stateOf(p, region) === 'ok'),
		limited: rows.some((r) => r.state === 'limit') || disks.some((d) => d.limit),
	};
}
