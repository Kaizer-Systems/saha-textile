import {
	type AgentFrame,
	type LayoutFile,
	type ResolvedScaling,
	type ScaledPart,
	resolveScaling,
	roomFor,
	standingOf,
} from '@saha-textile/release-console-contracts';

/**
 * The Copies panel on Fleet › the server (droplet brief round 2, picture 2): one card for every long-running part, each
 * with what runs, its standing count from the layout's `copies:`, what one copy takes, the copies picker (the current
 * count marked "now", a number the server has no room for or the part's own rule refuses dimmed with its reason), the
 * room check, and the button. Built from the server's agent frame and its environment's layout.
 */

export type CardPart = 'shop' | 'api' | 'admin' | 'worker' | 'mongo' | 'redis' | 'search' | 'edge';
/** The parts the Scale workflow and the server's bin/scale.sh change; the others change with the layout. */
export const SCALED: readonly CardPart[] = ['shop', 'api', 'admin', 'worker'];
const SERVICE: Record<CardPart, string> = {
	shop: 'storefront',
	api: 'api',
	admin: 'admin',
	worker: 'worker',
	mongo: 'mongo',
	redis: 'redis',
	search: 'meilisearch',
	edge: 'edge',
};
const MB = 1024 ** 2;

export interface CardOption {
	n: number;
	label: string;
	/** Why it cannot be picked, or null. */
	refusal: string | null;
	/** The phone's shorter label (the number alone; "1 + 1" for a standby). */
	phone: string;
}
export interface CopiesCard {
	part: CardPart;
	name: string;
	sub: string;
	pill: { text: string; tone: 'g' | 'a' };
	running: number;
	runningWords: string;
	standingWords: string;
	eachLabel: string;
	eachWords: string;
	label: string;
	options: CardOption[];
	/** The line beside the picker. */
	reason: string;
	/** The hint by "No change". */
	hint: string;
	/** One copy's memory limit, in MB (its container's), or null. */
	eachMb: number | null;
	scalable: boolean;
	/** The phone's words (Part 8, picture 2): shorter sub, running and standing lines; no Each line for some parts. */
	phone: { sub: string; running: string; standing: string; each: string | null };
}
export interface Room {
	cores: number;
	idle: number | null;
	totalMb: number | null;
	freeMb: number | null;
}

/** The machine's idle cores and free memory from its frame (each core's busy share; total less used memory). */
export function roomOf(frame: AgentFrame): Room {
	const cores = frame.host.cores.length;
	const idle = cores ? frame.host.cores.reduce((a, c) => a + (100 - c) / 100, 0) : null;
	const total = frame.host.memTotal;
	const used = frame.host.memUsed;
	return {
		cores,
		idle: idle === null ? null : Math.round(idle * 10) / 10,
		totalMb: total === null ? null : Math.round(total / MB),
		freeMb: total === null || used === null ? null : Math.round((total - used) / MB),
	};
}

const READY = 'configured today at 1, ready to raise';
const order = (n: number) => ['', 'first', 'second', 'third', 'fourth', 'fifth'][n] ?? `${n}th`;
export const ordinal = order;
/** "3 and 4", "2, 3 and 4". */
const joined = (ns: number[]) =>
	ns.length < 2 ? ns.join('') : `${ns.slice(0, -1).join(', ')} and ${ns.at(-1) as number}`;

/** Every card of the panel for one server's frame and its environment's layout. */
export function copiesCards(
	frame: AgentFrame,
	layout: Pick<LayoutFile, 'environment' | 'copies' | 'scaling'>,
): CopiesCard[] {
	const scaling = resolveScaling(layout);
	const room = roomOf(frame);
	const running = (part: CardPart) =>
		frame.containers.filter((c) => c.service === SERVICE[part] && c.state === 'running');
	const parts: CardPart[] = ['shop', 'api', 'admin', 'worker', 'mongo', 'redis', 'search', 'edge'];
	return parts.flatMap((part) => {
		const list = running(part);
		if (!list.length) return [];
		const n = list.length;
		const limit = list[0]?.memLimit ?? null;
		const eachMb = limit === null ? null : Math.round(limit / MB);
		const standing = standingOf(layout.copies, part);
		const key = part === 'edge' ? 'edge' : part;
		const auto = SCALED.includes(part) ? scaling.parts[part as ScaledPart] : null;
		const range = auto && auto.mode !== 'off' ? ` · auto range ${auto.min} to ${auto.max}` : '';
		const standingWords =
			part === 'edge'
				? `${standing} · layout file copies: edge: ${standing} · one per server`
				: `${standing} · layout file copies: ${key}: ${standing}${range || (standing === 1 ? ` · ${READY}` : '')}`;
		const names = list.map((c) => c.name.replace(/^saha-textile-/, ''));
		const scalable = auto !== null;
		const cpu = list.reduce((a, c) => a + (c.cpu ?? 0), 0) / n;
		const eachWords = `${eachWordsOf(part, cpu)}${eachMb === null ? '' : ` · up to ${eachMb.toLocaleString('en-IN')} MB`}`;
		const options = optionsOf(part, n, eachMb, room, scaling);
		const roomDim = options.filter((o) => o.refusal?.startsWith('Not enough room')).map((o) => o.n);
		const p95 =
			frame.upstreamP95Ms?.[part as ScaledPart] ??
			frame.requests?.services?.find((s) => s.service === SERVICE[part])?.p95 ??
			null;
		const line = auto?.up.p95Ms ?? null;
		const busy = p95 !== null && line !== null && p95 > line;
		const runningWords =
			part === 'mongo'
				? `${n} member${n === 1 ? '' : 's'} · ${names.join(', ')}${n === 1 ? ' (primary)' : ''}`
				: part === 'redis'
					? n === 1
						? `main only · ${names[0] as string}, no standby`
						: `main + ${n - 1} standby · ${names.join(', ')}`
					: `${n} cop${n === 1 ? 'y' : 'ies'} · ${names.join(', ')}`;
		return [
			{
				part,
				name: NAMES[part],
				sub: SUBS[part],
				pill: { text: pillOf(part, p95, busy, frame, list), tone: busy ? 'a' : 'g' },
				running: n,
				runningWords,
				standingWords,
				eachLabel: part === 'mongo' ? 'Each member' : 'Each copy',
				eachWords,
				label: part === 'mongo' ? 'Members' : part === 'redis' ? 'Main + standby' : 'Copies',
				options,
				reason: roomDim.length
					? `${joined(roomDim)} need${roomDim.length === 1 ? 's' : ''} more room than this server has`
					: RULE_WORDS[part],
				hint: HINTS[part],
				eachMb,
				scalable,
				phone: {
					sub: PHONE_SUBS[part],
					running: scalable ? `${n} · ${names.join(', ')}` : runningWords,
					standing: scalable
						? `${standing}${range || (standing === 1 ? ` · ${READY}` : '')}`
						: part === 'edge'
							? `${standing} · one per server`
							: `${standing} · layout file copies: ${key}: ${standing}`,
					each: part === 'redis' || part === 'search' || part === 'edge' ? null : eachWords,
				},
			},
		];
	});
}

const NAMES: Record<CardPart, string> = {
	shop: 'shop',
	api: 'api',
	admin: 'admin',
	worker: 'worker',
	mongo: 'MongoDB',
	redis: 'Redis',
	search: 'Meilisearch',
	edge: 'edge',
};
const SUBS: Record<CardPart, string> = {
	shop: 'storefront · page server',
	api: 'NestJS · checkout and shop data',
	admin: 'admin panel · static files',
	worker: 'images and video',
	mongo: 'database · replica set rs0',
	redis: 'job queues',
	search: 'search · a full index each',
	edge: 'Nginx · in front of every part',
};
/** The phone's shorter words under a part's name (Part 8, picture 2). */
const PHONE_SUBS: Record<CardPart, string> = {
	...SUBS,
	shop: 'page server',
	api: 'checkout and shop data',
};
const RULE_WORDS: Record<CardPart, string> = {
	shop: '1 copy: a crash stops the shop until it restarts',
	api: '1 copy: a crash stops checkout until it restarts',
	admin: '1 copy: a crash stops the admin until it restarts',
	worker: 'the queue gives each job to one copy',
	mongo: '2 and 4: a replica set needs an odd number of members',
	redis: 'a standby copies the main and takes over if it stops',
	search: 'each copy holds a full index, on a server of its own',
	edge: 'more edges need a load balancer in front',
};
const HINTS: Record<CardPart, string> = {
	shop: 'Pick a number to scale the shop',
	api: 'Pick a number to scale the API',
	admin: 'Pick a number to scale the admin',
	worker: 'Pick a number to scale the worker',
	mongo: '3 and 5 need more servers',
	redis: 'A standby needs a server of its own',
	search: 'More copies need more servers',
	edge: 'The edge stays one per server',
};

function eachWordsOf(part: CardPart, cpu: number): string {
	switch (part) {
		case 'shop':
		case 'api':
			return cpu < 50
				? 'under half a core now'
				: `about ${Math.round(cpu / 100)} core${Math.round(cpu / 100) > 1 ? 's' : ''} now`;
		case 'admin':
			return 'almost no CPU';
		case 'worker':
			return '2 cores when encoding';
		case 'mongo':
			return 'the full data';
		case 'search':
			return 'a full index';
		default:
			return 'little CPU';
	}
}

function pillOf(
	part: CardPart,
	p95: number | null,
	busy: boolean,
	frame: AgentFrame,
	list: AgentFrame['containers'],
): string {
	const state = busy ? 'busy' : 'calm';
	if (part === 'shop' || part === 'api' || part === 'admin')
		return `p95 ${p95 === null ? '—' : `${Math.round(p95).toLocaleString('en-IN')} ms`} · ${state}`;
	if (part === 'worker') {
		const waiting = frame.scaler?.queueWaiting ?? null;
		return `${waiting === null ? 'queue —' : waiting ? `${waiting} waiting` : 'queue empty'} · ${state}`;
	}
	if (part === 'mongo') return `primary · ${state}`;
	if (part === 'edge') {
		const r = frame.requests;
		return `${r && r.seconds > 0 ? `${Math.round(r.count / r.seconds)} req/s` : '— req/s'} · ${state}`;
	}
	return `${Math.round((list[0]?.mem ?? 0) / MB)} MB · ${state}`;
}

/** The picker's options for a part, each refused with its reason where the server or the part's rule says no. */
export function optionsOf(
	part: CardPart,
	now: number,
	eachMb: number | null,
	room: Room,
	scaling: ResolvedScaling,
): CardOption[] {
	const label = (n: number, base: string) => (n === now ? `${base} · now` : base);
	const option = (n: number, base: string, refusal: string | null): CardOption => ({
		n,
		label: label(n, base),
		refusal,
		phone: base === '1 per server' ? '1' : base,
	});
	if (part === 'mongo')
		return [1, 2, 3, 4, 5].map((n) =>
			option(
				n,
				String(n),
				n === now
					? null
					: n % 2 === 0
						? 'A replica set needs an odd number of members'
						: 'Needs more servers: each member on its own server',
			),
		);
	if (part === 'redis')
		return [1, 2, 3, 4].map((n) =>
			option(
				n,
				n === 1 ? '1' : `1 + ${n - 1}`,
				n === now ? null : 'A standby runs on a server of its own: change it in Run › Layout',
			),
		);
	if (part === 'edge')
		return [1, 2, 3, 4].map((n) =>
			option(
				n,
				n === 1 ? '1 per server' : String(n),
				n === now ? null : 'More edges need a load balancer in front',
			),
		);
	if (part === 'search')
		return [1, 2, 3, 4].map((n) =>
			option(
				n,
				String(n),
				n === now
					? null
					: n > 3
						? 'Up to 3 search copies'
						: 'Each copy runs on a server of its own: change it in Run › Layout',
			),
		);
	return [1, 2, 3, 4].map((n) =>
		option(n, String(n), roomFor(n, now, eachMb, { freeMb: room.freeMb, idleCores: room.idle }, scaling.guards)),
	);
}

/** The room check's two lines for a pick: what the server has and, above the running count, what the pick needs. */
export function roomWords(card: CopiesCard, pick: number, room: Room, guards: ResolvedScaling['guards']) {
	const added = pick - card.running;
	const cores = `${room.idle === null ? '—' : room.idle} of ${room.cores}`;
	const free = room.freeMb === null ? '—' : `${(room.freeMb / 1024).toFixed(1)} GB`;
	if (added <= 0 || !card.scalable) return { cores, free, coresOk: null, memOk: null };
	const needCores = added * guards.idleCores;
	const needMb = card.eachMb === null ? null : added * (card.eachMb + guards.spareMb);
	return {
		cores: `${cores} · needs ${needCores}`,
		free: needMb === null ? free : `${free} · needs ${(needMb / 1024).toFixed(2)}`,
		coresOk: room.idle === null ? null : room.idle >= needCores,
		memOk: needMb === null || room.freeMb === null ? null : room.freeMb >= needMb,
	};
}

/** The title row's tag: the parts running more than one copy ("shop ×2 · api ×2"), or none. */
export function copiesTag(cards: Pick<CopiesCard, 'name' | 'running' | 'part'>[]): string | null {
	const many = cards.filter((c) => c.running > 1 && c.part !== 'edge').map((c) => `${c.name} ×${c.running}`);
	return many.length ? many.join(' · ') : null;
}

/** The panel's auto-scaling tag from the layout: on, watch only, or off (the shop's and the API's mode). */
export function modeWords(layout: Pick<LayoutFile, 'environment' | 'copies' | 'scaling'>): string {
	const s = resolveScaling(layout);
	const modes = new Set([s.parts.shop.mode, s.parts.api.mode]);
	if (modes.has('on')) return 'AUTO-SCALING · ON';
	return modes.has('watch') ? 'AUTO-SCALING · WATCH ONLY' : 'AUTO-SCALING · OFF';
}

/** How many more copies of a part fit on the server now by its own rule (cores, then memory), up to 4 in all. */
export function moreFits(
	card: Pick<CopiesCard, 'running' | 'eachMb'>,
	room: Room,
	guards: ResolvedScaling['guards'],
): number {
	let more = 0;
	const free = { freeMb: room.freeMb, idleCores: room.idle };
	while (
		card.running + more < 4 &&
		roomFor(card.running + more + 1, card.running, card.eachMb, free, guards) === null
	)
		more++;
	return more;
}

/** A memory limit as Settings writes it: "768 MB", "1.5 GB"; "—" when not known. */
export function mbWords(mb: number | null): string {
	if (mb === null) return '—';
	return mb < 1024 ? `${mb} MB` : `${Number((mb / 1024).toFixed(1))} GB`;
}

/** A time on the zone's clock, "20:31". */
export function clockOf(t: number, zone: string): string {
	return new Intl.DateTimeFormat('en-GB', {
		timeZone: zone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(t);
}

/** The chart's window on the zone's clock: "today 18:00 to 23:00", or "15 Dec 22:00 to 03:00" past midnight. */
export function spanWords(from: number, to: number, zone: string): string {
	return `${whenWords(new Date(from).toISOString(), to, zone).replace(/^Today/, 'today')} to ${clockOf(to, zone)}`;
}

/** An Activity row's time on the zone's clock: "Today 20:31", or "9 Dec 11:20" on another day. */
export function whenWords(at: string, now: number, zone: string): string {
	const day = (t: number) =>
		new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short' }).format(t);
	const t = Date.parse(at);
	return `${day(t) === day(now) ? 'Today' : day(t)} ${clockOf(t, zone)}`;
}

/** The Copies card's line on the phone's server page (Part 8, picture 1): "shop 2 · api 2 · shop busy · auto-scaling watch only". */
export function copiesCardWords(cards: Pick<CopiesCard, 'name' | 'running' | 'part' | 'pill'>[], mode: string): string {
	const counts = cards.filter((c) => c.part === 'shop' || c.part === 'api').map((c) => `${c.name} ${c.running}`);
	const busy = cards.filter((c) => c.pill.tone === 'a').map((c) => `${c.name} busy`);
	return [...counts, ...busy, mode.toLowerCase().replace(' · ', ' ')].join(' · ');
}
