import {
	type AcceptedWarning,
	type LayoutDataPart,
	type LayoutFile,
	type LayoutFinding,
	type LayoutFirewall,
	type LayoutMoveRun,
	type LayoutMoveStep,
	type LayoutPlan,
	type LayoutPlanAnswer,
	type LayoutServerFacts,
	type LayoutView,
	type LayoutWatch,
	type LayoutWatchLine,
	MOVE_WATCH_LINES,
	MOVE_WATCH_MINUTES,
	acceptedTitle,
	acceptedWarningsOf,
} from '@saha-textile/release-console-contracts';

import type { Tone } from '../kit/blocks';

/**
 * Run › Layout's words and figures (layouts brief 5NGCqfNLH7MksmZhHbceXP, approved 7 Dec 2026), worked out from the
 * environment's layout, the deploy's own plan of it, and what the console read about its servers. The screen
 * draws these as the approved frames do; nothing here reads anything.
 */

export const DATA_PARTS: readonly string[] = ['mongo', 'redis', 'search'];
/** The parts the shop cannot run without (scripts/deploy/layout/parts.mjs REQUIRED_SHOP_PARTS). */
export const REQUIRED_PARTS: readonly string[] = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];
const SHOP_ENVIRONMENTS: readonly string[] = ['development', 'staging', 'production'];
const COPIED: readonly string[] = ['api', 'shop'];

/** "a", "a and b", "a, b and c". */
export function list(words: readonly string[]): string {
	return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** A sentence's first letter in lower case and its last full stop gone (a check's reason in its table cell). */
export const clause = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1).replace(/\.$/, '');

/** Memory from a DigitalOcean size slug, in words: `s-2vcpu-4gb` → `4 GB`, `s-1vcpu-512mb-10gb` → `512 MB`. */
export function memoryWords(size: string): string | null {
	const m = /(?:^|-)(\d+)(gb|mb)(?:-|$)/.exec(size);
	return m ? `${m[1]} ${m[2] === 'gb' ? 'GB' : 'MB'}` : null;
}

/** Where each part runs in a layout (its first server, for a part that runs on several). */
export function placements(layout: LayoutFile | null): Map<string, string> {
	const out = new Map<string, string>();
	for (const [part, on] of placedOn(layout)) out.set(part, on[0] as string);
	return out;
}

/** Every server each part runs on: an app or web part may run on several (R3-E d), each with its own copies. */
export function placedOn(layout: LayoutFile | null): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const [name, server] of Object.entries(layout?.servers ?? {}))
		for (const part of server.parts) out.set(part, [...(out.get(part) ?? []), name]);
	return out;
}

/**
 * A part dragged from one server onto another: it leaves that server (which leaves the layout when nothing is left on
 * it) and joins the other; on the part's other servers it stays. Only app and web parts move this way; data parts move
 * with Move…. Each server keeps everything else it says (its volume, `neverLeads`).
 */
export function movePart(layout: LayoutFile, part: string, to: string, from: string): LayoutFile {
	const servers: LayoutFile['servers'] = {};
	for (const [name, server] of Object.entries(layout.servers)) {
		const parts = name === from ? server.parts.filter((p) => p !== part) : [...server.parts];
		if (name === to && !parts.includes(part as (typeof parts)[number])) parts.push(part as (typeof parts)[number]);
		if (parts.length) servers[name] = { ...server, parts };
	}
	return { ...layout, servers };
}

/**
 * The parts that run somewhere else than in the live layout: each server a part leaves, paired in order with a server
 * it joins. A part that only joins another server (one more server for the shop) or only leaves one is no move.
 */
export function movesOf(
	layout: LayoutFile | null,
	previous: LayoutFile | null,
): { part: string; from: string; to: string }[] {
	const now = placedOn(layout);
	const before = placedOn(previous);
	return [...now].flatMap(([part, on]) => {
		const was = before.get(part) ?? [];
		const left = was.filter((s) => !on.includes(s));
		const joined = on.filter((s) => !was.includes(s));
		return left.flatMap((from, i) => (joined[i] ? [{ part, from, to: joined[i] }] : []));
	});
}

/** One chip on a server card: a part (with its copies), a part that moves here or away, or what the plan adds. */
export interface PartChip {
	part: string;
	text: string;
	kind: 'part' | 'moving' | 'away' | 'plan';
}

/** A server card's chips in the frames' order: its parts, the parts leaving it, then the edge and the link. */
export function serverChips(name: string, answer: LayoutPlanAnswer): PartChip[] {
	const layout = answer.layout;
	const moves = movesOf(layout, answer.previous);
	const chips: PartChip[] = (layout?.servers[name]?.parts ?? []).map((part) => {
		const copies = COPIED.includes(part) ? (layout?.copies?.[part as 'api' | 'shop'] ?? 2) : 1;
		return {
			part,
			text: copies > 1 ? `${part} ×${copies}` : part,
			kind: moves.some((m) => m.part === part && m.to === name) ? 'moving' : 'part',
		};
	});
	for (const m of moves) if (m.from === name) chips.push({ part: m.part, text: `${m.part} → ${m.to}`, kind: 'away' });
	const planned = answer.plan?.servers.find((s) => s.name === name);
	if (planned?.edge) chips.push({ part: 'edge', text: 'edge', kind: 'plan' });
	if (planned?.link) chips.push({ part: 'link', text: 'link', kind: 'plan' });
	return chips;
}

/** A server's name in a finding's words (`db-2 has 1 GB…`), so its card and memory chip can carry the warning. */
const names = (finding: LayoutFinding, servers: string[]) =>
	servers.filter((s) => new RegExp(`(^|[^a-z0-9-])${s.replace(/-/g, '\\-')}([^a-z0-9-]|$)`).test(finding.wording));

/** One server card: its name, chips at the right, whether it is new, its figures, and whether a warning names it. */
export interface ServerCard {
	name: string;
	/** The chips in the heading; a chip with a title says more on hover (the accepted warning, B-D1). */
	tags: { t: string; tone: Tone; title?: string }[];
	isNew: boolean;
	facts: LayoutServerFacts | null;
	hot: boolean;
	/** It held a data part in the live layout (or holds one now, before any live release): Move a part… */
	canMove: boolean;
	chips: PartChip[];
	/** The phone's line under its name: memory, then the volume, or its figures. */
	summary: string;
	/**
	 * A server the branch's layout names and no droplet answers to: what Create this server makes from the layout
	 * (layout-server brief, approved 7 Dec: L2, P3).
	 */
	create: LayoutCreate | null;
	/** The warnings the saved layout accepts in writing for this server (round-7 brief B-D1). */
	accepted: AcceptedWarning[];
}

/** What Create this server makes from the layout: its region (BLR1), plan, and volume in GB when it has one. */
export interface LayoutCreate {
	region: string;
	size: string;
	volume: number | null;
}

/** The card's words (L2): "No droplet yet. Create this server makes it from the layout: BLR1, s-1vcpu-2gb, …". */
export const createLine = (c: LayoutCreate): string =>
	`No droplet yet. Create this server makes it from the layout: ${c.region}, ${c.size}${c.volume ? `, its ${c.volume} GB volume` : ''}, its keys and its first-boot file. Its figures start once its agent sends.`;

/** The phone row's line (P3): "from the layout · BLR1 · s-1vcpu-2gb · 20 GB volume". */
export const createSub = (c: LayoutCreate): string =>
	`from the layout · ${c.region} · ${c.size}${c.volume ? ` · ${c.volume} GB volume` : ''}`;

export function serverCards(view: LayoutView, answer: LayoutPlanAnswer): ServerCard[] {
	const layout = answer.layout;
	const open = answer.plan?.findings.filter((f) => !f.accepted) ?? [];
	const live = answer.previous;
	// The saved layout's acceptances, while the layout on screen still breaks those guidelines.
	const accepted = acceptedWarningsOf(answer);
	return Object.entries(layout?.servers ?? {}).map(([name, server]) => {
		const facts = view.servers.find((s) => s.name === name) ?? null;
		const named = open.filter((f) => names(f, [name]).length > 0);
		const memory = memoryWords(server.size);
		const isNew = !live?.servers[name];
		// Only a server of the branch's saved layout file: with none, `committed` is today's arrangement, and Create
		// refuses a server that is not in the file (the same rule as Create droplet's chips).
		const committed = view.plan.source === 'file' ? view.plan.committed?.servers[name] : undefined;
		const create: LayoutCreate | null =
			committed && facts && !facts.droplet
				? { region: committed.region.toUpperCase(), size: committed.size, volume: committed.volume ?? null }
				: null;
		const mine = accepted.get(name) ?? [];
		const tags: ServerCard['tags'] = [{ t: server.region, tone: 'm' }];
		if (memory) tags.push({ t: memory, tone: named.some((f) => f.check === 'server-memory') ? 'a' : 'm' });
		if (server.volume) tags.push({ t: `${server.volume} GB volume`, tone: 'm' });
		if (facts?.privateIp) tags.push({ t: facts.privateIp, tone: 'm' });
		if (create) tags.push({ t: 'no droplet', tone: 'a' });
		// B-D1: the amber chip takes the "new" chip's place, its hover saying which warning and when.
		if (mine.length)
			tags.push({ t: 'accepted warning', tone: 'a', title: mine.map((a) => acceptedTitle(a)).join('\n') });
		else if (isNew) tags.push({ t: 'new', tone: 'v' });
		const holds = (live ?? layout)?.servers[name]?.parts ?? [];
		const figures = facts && facts.cpu !== null ? [`CPU ${facts.cpu}%`, `RAM ${facts.ram ?? 0}%`] : [];
		return {
			name,
			tags,
			isNew,
			facts,
			hot: named.length > 0 || mine.length > 0,
			canMove: holds.some((p) => DATA_PARTS.includes(p)),
			chips: serverChips(name, answer),
			summary: [
				...(create ? ['no droplet yet'] : []),
				memory ?? server.size,
				...(server.volume ? [`${server.volume} GB volume`] : figures),
			].join(' · '),
			create,
			accepted: mine,
		};
	});
}

/** The four figures over the board (D1). */
export interface LayoutStat {
	label: string;
	value: string;
	tone: Tone;
	sub: string;
}

export function layoutStats(answer: LayoutPlanAnswer): LayoutStat[] {
	const layout = answer.layout;
	const servers = Object.keys(layout?.servers ?? {});
	const isNew = servers.filter((s) => !answer.previous?.servers[s]).length;
	const where = placements(layout);
	const required = SHOP_ENVIRONMENTS.includes(answer.environment) ? REQUIRED_PARTS : [...where.keys()];
	const twice = answer.plan?.findings.filter((f) => f.check === 'part-twice') ?? [];
	const spread = [...placedOn(layout)].find(([, on]) => on.length > 1);
	const moves = movesOf(layout, answer.previous);
	const findings = answer.plan?.findings ?? [];
	const stops = findings.filter((f) => f.level === 'stop').length;
	const warns = findings.filter((f) => f.level === 'warn' && !f.accepted).length;
	const accepted = findings.filter((f) => f.accepted).length;
	return [
		{
			label: 'Servers',
			value: String(servers.length),
			tone: 'c',
			sub: `${servers.length - isNew} live · ${isNew} new`,
		},
		{
			label: 'Parts placed',
			value: `${required.filter((p) => where.has(p)).length} of ${required.length}`,
			tone: 'c',
			sub: twice.length
				? 'a part is on two servers'
				: spread
					? `${spread[0]} on ${spread[1].length} servers`
					: 'each on one server',
		},
		{
			label: 'Moves in this release',
			value: String(moves.length),
			tone: 'c',
			sub: moves.length ? moves.map((m) => `${m.part} → ${m.to}`).join(' · ') : 'none',
		},
		stops
			? {
					label: 'Checks',
					value: `${stops} ${stops > 1 ? 'stops' : 'stop'}`,
					tone: 'r',
					sub: 'change the layout',
				}
			: warns
				? {
						label: 'Checks',
						value: `${warns} ${warns > 1 ? 'warnings' : 'warning'}`,
						tone: 'a',
						sub: 'accept or change',
					}
				: {
						label: 'Checks',
						value: 'all met',
						tone: 'g',
						sub: accepted ? `${accepted} accepted in writing` : 'nothing to accept',
					},
	];
}

/** The line under the title: what the draft started from, and where names and addresses live (D1). */
export function draftNote(view: LayoutView): string {
	const file = `layouts/${view.target}.yaml`;
	const moving = moveProgress(view);
	// C-D1: while a part moves, what moves; B-D1: a saved file with no live release yet, when it was saved.
	if (moving) return `${file} · ${moving.part} moves to ${moving.to} in this release`;
	const from = view.live
		? `draft from the live release ${view.live.release}`
		: view.plan.source === 'default'
			? `draft from today's arrangement: no layout file on ${view.branch} yet`
			: view.saved
				? `${file} · saved ${new Date(view.saved).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
				: file;
	return `${from} · names only go to git; addresses stay in Infisical`;
}

/** One row of the Checks table (D2). */
export interface CheckRow {
	what: string;
	result: string;
	tone: Tone;
	why: string;
}

const NOT_CHECKED = {
	folders: "Not checked: the servers' /servers folders and whether they answer.",
	memory: "Not checked: the servers' memory against last week's peaks (no figures yet).",
};

/**
 * The guideline checks (brief A10) as the Checks card lists them: each met one, each one that could not be checked,
 * then the warnings and stops with the plan's own words and reasons.
 */
export function checkRows(answer: LayoutPlanAnswer, view: LayoutView | null = null): CheckRow[] {
	const plan = answer.plan;
	if (!plan) return [];
	const found = new Set(plan.findings.map((f) => f.check));
	const met = (what: string, why: string): CheckRow => ({ what, result: '✓ met', tone: 'g', why });
	const rows: CheckRow[] = [];
	const servers = Object.entries(answer.layout?.servers ?? {});
	const newOnes = servers.map(([n]) => n).filter((n) => !answer.previous?.servers[n]);
	if (!found.has('part-twice'))
		rows.push(
			met(
				'No part placed twice',
				'the shop, admin, API and worker may run on several servers, each with its own copies',
			),
		);
	if (!plan.notes.includes(NOT_CHECKED.folders)) {
		if (!found.has('server-folder') && !found.has('server-address'))
			rows.push(
				met(
					newOnes.length
						? `${list(newOnes)} ${newOnes.length > 1 ? 'have their' : 'has its'} /servers folder in Infisical`
						: 'Every server has its /servers folder in Infisical',
					'SSH host, host key, private address, deploy key',
				),
			);
		if (!found.has('server-unreachable')) rows.push(met('Every server answers', 'read just now'));
	}
	const regions = [...new Set(servers.map(([, s]) => s.region))];
	if (!found.has('api-db-same-region') && !found.has('shop-api-same-region'))
		rows.push(
			met(
				regions.length === 1 ? `All servers in one region (${regions[0]})` : 'The API with its data and shop',
				'no round trip between regions',
			),
		);
	// Room for each data part that moves (brief A10, move-disk): free disk against 1.5 × the data, where both are known.
	for (const m of movesOf(answer.layout, answer.previous)) {
		const free = view?.servers.find((s) => s.name === m.to)?.diskFreeGb ?? null;
		const size = view?.dataGb[m.part];
		if (!DATA_PARTS.includes(m.part) || free === null || size === undefined || found.has('move-disk')) continue;
		if (free >= size * 1.5)
			rows.push(met(`${m.to} has room for ${m.part}`, `${free} GB free; 1.5 × ${sizeWords(size)} needed`));
	}
	if (!plan.notes.includes(NOT_CHECKED.memory) && !found.has('server-memory'))
		rows.push(met("Every server holds its parts' peaks", "last week's memory at its highest"));
	for (const note of plan.notes)
		rows.push({
			what: note.replace(/^Not checked: /, '').replace(/^./, (c) => c.toUpperCase()),
			result: 'not checked',
			tone: 'm',
			why: '',
		});
	const ordered = [
		...plan.findings.filter((f) => f.level === 'warn'),
		...plan.findings.filter((f) => f.level === 'stop'),
	];
	for (const f of ordered)
		rows.push({
			what: f.wording.replace(/\.$/, ''),
			result: f.level === 'stop' ? '✗ stops' : f.accepted ? '✓ accepted' : '! warns',
			tone: f.level === 'stop' ? 'r' : f.accepted ? 'g' : 'a',
			why: clause(f.why),
		});
	return rows;
}

/** Each data part's move, in brief A6's words; the name the API's settings keep. */
const MOVE_EFFECT: Record<string, { effect: string; setting: string }> = {
	mongo: {
		effect: 'a second member copies everything live; a few seconds at the hand-over',
		setting: 'MONGODB_HOST',
	},
	redis: {
		effect: "Redis's saved data is copied while the shop runs; background jobs pause about a minute at the switch",
		setting: 'REDIS_HOST',
	},
	search: {
		effect: 'a fresh index built from the database, no downtime; search reads “degraded” until it is ready',
		setting: 'MEILISEARCH_HOST',
	},
};

/**
 * What this release changes (D2): each part that moves and what follows from it (the name that now points at its
 * new server, that server's firewall and certificate), then the plan's other changes in its own words. With no
 * live release yet, the plan's words as they are: the whole layout is new.
 */
export function changeRows(answer: LayoutPlanAnswer): string[] {
	const plan = answer.plan;
	if (!plan) return [];
	if (!answer.previous) return plan.changes.map((c) => c.words);
	const env = plan.environment;
	const moves = movesOf(answer.layout, answer.previous);
	const moved = new Set(moves.map((m) => m.part));
	const rows: string[] = [];
	for (const m of moves) {
		const data = MOVE_EFFECT[m.part];
		rows.push(
			data
				? `${m.part} moves ${m.from} → ${m.to}: ${data.effect}.`
				: `${m.part} moves ${m.from} → ${m.to}: it starts on ${m.to}, then stops on ${m.from}.`,
		);
		for (const s of plan.servers.filter((x) => x.outbound.some((o) => o.part === m.part && o.server === m.to)))
			rows.push(
				data
					? `${s.name}: ${data.setting} stays ${m.part}.${env}.internal; the name now points at ${m.to}.`
					: `${s.name}: ${m.part}.${env}.internal now points at ${m.to}.`,
			);
		const target = plan.servers.find((x) => x.name === m.to);
		const inbound = target?.inbound.find((i) => i.part === m.part);
		if (inbound) rows.push(`Firewall ${m.to}: ${inbound.port} open to ${list(inbound.from)} only.`);
		if (target?.link && inbound)
			rows.push(`Certificate issued for ${m.part}.${env}.internal on ${m.to} (internal authority, 90 days).`);
	}
	const newOnly = Object.entries(answer.layout?.servers ?? {})
		.filter(([name, s]) => !answer.previous?.servers[name] && s.parts.every((p) => moved.has(p)))
		.map(([name]) => `${name} is new:`);
	for (const c of plan.changes) {
		if (['link', 'data-move', 'part-moves'].includes(c.kind)) continue;
		if (c.kind === 'new-server' && newOnly.some((n) => c.words.startsWith(n))) continue;
		rows.push(c.words);
	}
	return rows;
}

/** One row of Links between servers (D2, D3): who reaches what, by which name and port, and the firewall's rule. */
export interface LinkRow {
	from: string;
	reaches: string;
	as: string;
	port: string;
	firewall: string;
}

export function linkRows(plan: LayoutPlan | null): LinkRow[] {
	const rows: LinkRow[] = [];
	const env = plan?.environment ?? '';
	for (const server of plan?.servers ?? []) {
		const byTarget = new Map<string, LayoutPlan['servers'][number]['outbound']>();
		for (const out of server.outbound) byTarget.set(out.server, [...(byTarget.get(out.server) ?? []), out]);
		for (const [target, outs] of byTarget) {
			const parts = outs.map((o) => o.part);
			rows.push({
				from: server.name,
				reaches: `${parts.join(', ')} on ${target}`,
				as: parts.length > 1 ? `${parts.join(' · ')} .${env}.internal` : `${parts.join('')}.${env}.internal`,
				port: outs.map((o) => o.port).join(' · '),
				firewall: `${target} lets in ${server.name}`,
			});
		}
	}
	return rows;
}

/** One server's Cloud Firewall (D3): the ports it opens, and to whom. */
export function firewallRows(firewall: LayoutFirewall[]): { server: string; ports: string; from: string }[] {
	return firewall.map((f) => ({
		server: f.server,
		ports: f.inbound.map((r) => r.port).join(' · ') || 'none',
		from:
			[
				...new Set(f.inbound.flatMap((r) => ('cloudflare' in r.from ? ['Cloudflare only'] : r.from.servers))),
			].join(' · ') || 'nobody',
	}));
}

/** The open warnings (no written acceptance yet) and the stops of a plan. */
export const openWarnings = (answer: LayoutPlanAnswer | null): LayoutFinding[] =>
	answer?.plan?.findings.filter((f) => f.level === 'warn' && !f.accepted) ?? [];
export const stopsOf = (answer: LayoutPlanAnswer | null): LayoutFinding[] =>
	answer?.plan?.findings.filter((f) => f.level === 'stop') ?? [];

/**
 * The layout Save sends with the warnings accepted in the sheet (D4): each in writing, by the owner, today, with its
 * reason and the warning's exact words, after any the file already holds. The sheet binds the 5-second wait on the
 * console's server to exactly this body.
 */
export function acceptedLayout(
	layout: LayoutFile,
	accepted: { finding: LayoutFinding; reason: string }[],
	today: string,
): LayoutFile {
	return {
		...layout,
		accepted: [
			...(layout.accepted ?? []),
			...accepted.map(({ finding, reason }) => ({
				check: finding.check as NonNullable<LayoutFile['accepted']>[number]['check'],
				by: 'owner',
				date: today,
				reason,
				warning: finding.wording,
			})),
		],
	};
}

/** The acceptance sheet's tick (D4): "I understand … and I accept this.", in each guideline's words. */
export function understand(finding: LayoutFinding, layout: LayoutFile | null): string {
	const server = names(finding, Object.keys(layout?.servers ?? {}))[0] ?? '';
	const parts = layout?.servers[server]?.parts ?? [];
	const what: Record<string, string> = {
		'api-db-same-region': 'the shop will be slower',
		'shop-api-same-region': 'pages will be slower',
		'console-with-shop': "a break-in on the shop would reach the console's keys",
		'server-memory': `${list(parts.length ? [...parts] : ['its parts'])} may be stopped for memory`,
		'copies-one': 'a crash means downtime until the restart',
		'data-volume': 'rebuilding the server would lose its data, except from backups',
	};
	return `I understand ${what[finding.check] ?? 'the layout works, but worse than recommended'}, and I accept this.`;
}

/** Move a part…'s words per data part (D5, brief A6's table). */
/** A data part's size as D7 writes it: GB to one place from 1 GB, MB below (its agent's volume sizes). */
export function sizeWords(gb: number): string {
	return gb >= 1 ? `${Math.round(gb * 10) / 10} GB` : `${Math.round(gb * 1024)} MB`;
}

/**
 * D6 and P3's line under a move: the shop's and checkout's state from the agents (the shop and API parts' containers)
 * first, when an agent sends, then the part's own words (desktop) or "safe until step 5" (phone, `safe` given).
 */
export function movingLine(shop: LayoutView['shop'], during: string, safe?: boolean): { text: string; down: boolean } {
	// U9: "Shop up · checkout down", or "Shop down" alone (no checkout without the shop).
	const said = shop && (shop.shop ? `Shop up · checkout ${shop.checkout ? 'up' : 'down'}` : 'Shop down');
	const tail = safe ? ' · safe until step 5' : '';
	const down = !!shop && !(shop.shop && shop.checkout);
	if (!said) return { text: `${during}${tail}`, down };
	return { text: safe === undefined ? `${said} · ${clause(during)}` : `${said}${tail}`, down };
}

export const PART_WORDS: Record<string, { cost: string; now: string; during: string }> = {
	mongo: {
		cost: 'a few seconds at hand-over',
		now: 'the database needs no window',
		during: 'The shop keeps running · a few seconds at the hand-over',
	},
	redis: {
		cost: 'jobs pause about 1 min',
		now: 'about 1 minute without background jobs',
		during: 'Background jobs run until the switch (about 1 minute without them)',
	},
	search: {
		cost: 'rebuilt, no downtime',
		now: 'search needs no window',
		during: 'Search reads “degraded” until the new index is ready',
	},
};

/** A step's words before its log line exists (D6), from brief A6. */
export function stepWords(
	key: LayoutMoveStep['key'],
	part: string,
	from: string,
	to: string,
	environment: string,
): string {
	const words: Record<LayoutMoveStep['key'], string> = {
		check: `Check: ${to} answers · room for 1.5 × the data · the same version`,
		backup: `Back up: the nightly backup of ${from}, now`,
		copy:
			part === 'mongo'
				? `Copy: a second member on ${to} copies everything live`
				: part === 'redis'
					? `Copy: ${to} follows ${from}`
					: 'Copy: nothing to copy; the index is built from the database',
		verify:
			part === 'mongo'
				? 'Verify: the same documents and indexes on both'
				: part === 'redis'
					? 'Verify: the same keys on both'
					: 'Verify: search answers on the new server',
		switch:
			part === 'redis'
				? `Switch: jobs pause, ${to} takes over, jobs resume`
				: `Switch: ${part}.${environment}.internal points at ${to}`,
		watch: 'Watch 30 minutes',
		keep: `Keep the old copy on ${from} for 7 days`,
	};
	return words[key];
}

/** The move under way (D6, P3): its place in the seven steps and how far it has come. */
export interface MoveProgress {
	run: LayoutMoveRun;
	part: string;
	from: string;
	to: string;
	/** The step under way, failed, or the next one (0-6). */
	at: number;
	/** Before the switch (step 5): Stop and put back is still safe. */
	safe: boolean;
	percent: number;
}

export function moveProgress(view: LayoutView): MoveProgress | null {
	// The run whose job runs, not a newer one waiting behind it (review R6 A6).
	const open = view.moves.filter((m) => m.action === 'move' && m.status !== 'completed');
	const run = open.find((m) => m.status === 'in_progress') ?? open[0];
	if (!run) return null;
	const at = run.steps.findIndex((s) => s.state === 'now' || s.state === 'failed');
	// A move the watch put back stays on its watch (step 6) while it goes back.
	const step = view.watch?.runId === run.id && view.watch.worse ? 5 : at < 0 ? 0 : at;
	const done = run.steps.filter((s) => s.state === 'done').length;
	const live = placements(view.plan.previous);
	return {
		run,
		part: run.part,
		from: run.from ?? live.get(run.part) ?? '',
		to: run.to ?? placements(view.plan.committed).get(run.part) ?? '',
		at: step,
		safe: run.steps.find((s) => s.key === 'switch')?.state === 'todo',
		percent: Math.round(((done + 0.5) / 7) * 100),
	};
}

/** A move's step on the phone (P3): its name, and its detail on the line under it. */
export function stepParts(words: string): { name: string; detail: string } {
	const at = words.indexOf(': ');
	if (at > 0) return { name: words.slice(0, at), detail: words.slice(at + 2) };
	const lead = /^(Watch|Keep) (.*)$/.exec(words);
	return lead ? { name: String(lead[1]), detail: String(lead[2]) } : { name: words, detail: '' };
}

/** A data part a server held in the live layout, or holds now (before any live release). */
export function dataPartsOn(server: string, answer: LayoutPlanAnswer): LayoutDataPart[] {
	const parts = (answer.previous ?? answer.layout)?.servers[server]?.parts ?? [];
	return parts.filter((p): p is LayoutDataPart => DATA_PARTS.includes(p));
}

/**
 * Why Move… greys a server in its To list (layouts brief: "one without room (1.5 × the data) or on another version is
 * greyed, with the reason"), as move-part.sh's check refuses it: free disk below 1.5 × the part's data, or the part
 * already running there on another version than this branch's. Null when it can be chosen.
 */
export function targetOff(
	facts: LayoutServerFacts | undefined,
	part: string,
	sizeGb: number | undefined,
	wanted: string | undefined,
): string | null {
	const free = facts?.diskFreeGb ?? null;
	if (free !== null && sizeGb !== undefined && free < sizeGb * 1.5) return `no room for 1.5 × ${sizeWords(sizeGb)}`;
	const other = wanted && facts?.running.find((r) => r.part === part && r.version !== wanted);
	return other ? `runs ${other.version}, this branch ${wanted}` : null;
}

/**
 * Why Move… cannot start, in move-part.sh's own words (brief A-9: a data move needs a live layout with more than one
 * server), or why the chosen server is not where the branch's layout puts the part; null when it can.
 */
export function moveRefusal(view: LayoutView, part: string, to: string): string | null {
	if (!view.live || !view.plan.previous)
		return 'No live release records its layout yet: deploy this layout first, then move.';
	if (Object.keys(view.plan.previous.servers).length < 2)
		return 'Everything still runs on one server: deploy a layout that moves the apps off it first, then move the data.';
	const where = placements(view.plan.committed).get(part);
	if (where !== to)
		return `${view.branch}'s layout puts ${part} on ${where ?? 'no server'}: save the layout with ${part} on ${to} and merge it first.`;
	return null;
}

/**
 * Each server's warnings the saved layout accepts in writing (round-7 brief part B), from the plan of the branch's
 * layout file in an environment's Layout view: Layout's chip and line here, Fleet's pill and the Live map's box and
 * panel there. A warning counts only while the layout still breaks the guideline, so the badge goes everywhere at once
 * when it no longer applies (contracts' acceptedWarningsOf).
 */
export function acceptedByServer(view: LayoutView | null): Map<string, AcceptedWarning[]> {
	return acceptedWarningsOf(view?.plan ?? null);
}
export { acceptedLine, acceptedTitle, dayMonth, type AcceptedWarning } from '@saha-textile/release-console-contracts';

/** One of the watch's four lines as C-D1 draws it: since the switch, the hour before, and its chip. */
export interface WatchRow {
	name: string;
	since: string;
	before: string;
	chip: { t: string; tone: Tone };
	/** What the line counts, on hover (job failures: the queues counted and left out). */
	hover: string | null;
}
const VERDICT: Record<LayoutWatchLine['verdict'], { t: string; tone: Tone }> = {
	same: { t: 'same', tone: 'g' },
	higher: { t: 'higher', tone: 'a' },
	worse: { t: 'worse', tone: 'r' },
	none: { t: '—', tone: 'm' },
};
const FEW: { t: string; tone: Tone } = { t: 'too few to judge', tone: 'm' };

/** The four lines in the pictures' order; before the watch's first minute, the kit's "—" and a grey chip. */
export function watchRows(watch: LayoutWatch | null): WatchRow[] {
	return MOVE_WATCH_LINES.map((l) => {
		const line = watch?.lines.find((x) => x.key === l.key);
		return {
			name: l.name,
			since: line?.since ?? '—',
			before: line?.before ?? '—',
			// Too little since the switch to judge (owner, review R6 A5): the figures, and never a verdict.
			chip: line?.few ? FEW : VERDICT[line?.verdict ?? 'none'],
			hover: line?.hover ?? null,
		};
	});
}

/** Where a move stands in its 30-minute watch: watching, with minutes done and left, or put back for what was worse. */
export interface WatchState {
	worse: string | null;
	done: number;
	left: number;
	putBackAt: string | null;
}

/**
 * C-D1 and C-D2: while step 6 runs, the minutes done and left (counted here from the step's start, so the screen
 * moves between the watch's minutely readings); once the watch found a line worse, what it was and when it put the
 * move back. Null outside the watch.
 */
export function watchState(m: MoveProgress, watch: LayoutWatch | null, now: number): WatchState | null {
	const mine = watch?.runId === m.run.id ? watch : null;
	if (mine?.worse) return { worse: mine.worse, done: mine.done, left: mine.left, putBackAt: mine.putBackAt };
	const step = m.run.steps.find((s) => s.key === 'watch');
	if (step?.state !== 'now') return null;
	const since = Date.parse(step.at ?? new Date(now).toISOString());
	const done = Math.min(MOVE_WATCH_MINUTES, Math.max(0, Math.floor((now - since) / 60_000)));
	return { worse: null, done, left: MOVE_WATCH_MINUTES - done, putBackAt: null };
}

/** The words under the move's bar (C-D1, C-D2), and the phone's card (C-P1). */
export function watchWords(m: MoveProgress, w: WatchState, phone: boolean): string {
	if (w.worse)
		return phone
			? `The watch found ${w.worse}: the console puts ${m.part} back on its own.`
			: `The watch found ${w.worse}: the console puts ${m.part} back on ${m.from} on its own (Undo move), as the move promised.`;
	return phone
		? `Clearly worse on any line, and the console puts ${m.part} back on its own.`
		: `Watching the shop since the switch, against the hour before it. Clearly worse on any line, and the console puts ${m.part} back on its own.`;
}

/** Minutes and seconds: "0:38". */
export const clock = (ms: number): string => {
	const s = Math.max(0, Math.round(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * What the move card's state line says the part does now (A6, C-D1, C-D2): background jobs paused 0:38 while Redis
 * switches, running again during the watch, paused while Redis goes back (or the part goes back), else the part's own
 * words. `alert` draws its icon red: a move being put back.
 */
export function moveDuring(m: MoveProgress, w: WatchState | null, now: number): { words: string; alert: boolean } {
	if (w?.worse) {
		const since = Date.parse(m.run.putBack?.at ?? w.putBackAt ?? new Date(now).toISOString());
		return {
			words:
				m.part === 'redis'
					? `Background jobs paused ${clock(now - since)} while redis goes back`
					: `${m.part} goes back to ${m.from}`,
			alert: true,
		};
	}
	if (w) return { words: 'Background jobs running', alert: false };
	const sw = m.run.steps.find((s) => s.key === 'switch');
	if (m.part === 'redis' && sw?.state === 'now' && sw.at)
		return { words: `Background jobs paused ${clock(now - Date.parse(sw.at))}`, alert: false };
	return { words: PART_WORDS[m.part]?.during ?? '', alert: false };
}
