import { SECURITY_EVENTS_CAP, SPACES_PLAN_BYTES } from '@saha-textile/release-console-contracts';

import { MONTHS } from './g2-figures';

import type { RingCard } from './ring-cards';
import type { DonutPart } from '../../kit/donut';
import type { HexGroup } from '../../kit/hex';
import type { LogBin } from '../../kit/loghist';
import type {
	AuditEntry,
	BillingView,
	ClientBuildsView,
	OpsMessagesView,
	SecurityEvent,
	SpacesUsage,
} from '@saha-textile/release-console-contracts';

/**
 * The figures of the R2 pictures G-13, G-14, G-17, G-19, G-20 and G-24 (round of 7 December), worked out from what
 * the console read; a figure nothing measured is the kit's empty state, never a number.
 */

/* ===== G-13 · per-core bars and the disk donut ===== */

const GIB = 1024 ** 3;
/** "926 GB": a size in whole gigabytes, as the donut says it under its figure. */
export const wholeGb = (bytes: number) => `${Math.round(bytes / GIB)} GB`;

/** The disk donut: used in its level's tone (cyan, amber from 85%, red from 95%), free faint cyan. */
export function diskParts(used: number, total: number): { pct: number; tone: string; parts: DonutPart[] } {
	const pct = total ? Math.max(0, Math.min(100, Math.round((used / total) * 100))) : 0;
	const tone = pct >= 95 ? 'r' : pct >= 85 ? 'a' : 'c';
	return {
		pct,
		tone,
		parts: [
			{ label: 'Used', pct, tone },
			{ label: 'Free', pct: 100 - pct, tone: 'c' },
		],
	};
}

/* ===== G-14 · Spaces rings against the plan ===== */

/** "3.1": gigabytes with one decimal. */
export const gb = (bytes: number) => (bytes / GIB).toFixed(1);

/**
 * G-14: each bucket's size in GB in the middle of its ring, the ring filled by its share of the 250 GB the Spaces
 * subscription includes (amber from 80%, red from 95%); a bucket whose list could not be read is an empty ring.
 */
export function bucketRings(usage: SpacesUsage): RingCard[] {
	return usage.buckets.map((b): RingCard => {
		const where = `${b.region} · CDN ${b.cdn ? 'on' : 'off'}`;
		if (b.bytes === null)
			return {
				key: b.name,
				pct: 0,
				tone: 'm',
				label: 'GB',
				text: '—',
				name: b.name,
				sub: `${where} · its size could not be read (${b.error})`,
			};
		const share = (b.bytes / SPACES_PLAN_BYTES) * 100;
		return {
			key: b.name,
			pct: share,
			tone: share >= 95 ? 'r' : share >= 80 ? 'a' : 'c',
			label: 'GB',
			text: gb(b.bytes),
			name: b.name,
			sub: `${where} · ${b.partial ? 'at least ' : ''}${gb(b.bytes)} GB of the 250 GB the plan includes`,
		};
	});
}

/** The card's chip: every bucket read, together, against the plan ("11.5 GB of 250 GB"). */
export function spacesTotal(usage: SpacesUsage): string {
	const read = usage.buckets.filter((b) => b.bytes !== null);
	if (!read.length) return '— of 250 GB';
	return `${gb(read.reduce((n, b) => n + (b.bytes as number), 0))} GB of 250 GB`;
}

/* ===== G-17 · the security event stream and the countries ===== */

/** One line of the event stream, in the log screen's words and colours (block red, a challenge amber, the rest grey). */
export interface EventLine {
	cls: string;
	word: string;
	lv: string;
	time: string;
	text: string;
	country: string;
}
const SOURCE_WORDS: Record<string, string> = {
	firewallManaged: 'managed rule',
	firewallCustom: 'custom rule',
	ratelimit: 'rate limit',
	securitylevel: 'security level',
	bic: 'browser check',
	hot: 'hotlink protection',
	uablock: 'user-agent rule',
	waf: 'managed rule',
};
/** The actions that stop a request at the edge: Cloudflare's block, and its closing of the connection. */
const BLOCK_ACTIONS = new Set(['block', 'drop', 'connection_close', 'force_connection_close']);
const isBlock = (e: SecurityEvent) => BLOCK_ACTIONS.has(e.action);

export function eventLine(e: SecurityEvent): EventLine {
	const block = isBlock(e);
	const challenge = e.action.includes('challenge');
	return {
		cls: block ? 'e' : challenge ? 'w' : '',
		lv: block ? 'lv-e' : challenge ? 'lv-w' : 'lv-i',
		word: block ? 'BLOCK' : challenge ? 'CHALL' : e.action.toUpperCase(),
		time: new Date(e.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
		text: `${e.ip} ${e.method} ${e.path} · ${SOURCE_WORDS[e.source] ?? e.source}${e.rule ? `: ${e.rule}` : ''}`,
		country: e.country || '··',
	};
}

/**
 * G-17's honeycomb, Blocks by country: the six countries whose requests Cloudflare blocked most in the day, most first,
 * each coloured by its share of the busiest (the busiest red); hovering a cell says how many. Events it only logged,
 * skipped, allowed or challenged are not blocks and are not counted (review R7 L7).
 */
export function countryHex(events: SecurityEvent[]): HexGroup[] {
	const counts = new Map<string, number>();
	for (const e of events.filter(isBlock)) {
		const c = e.country || '··';
		counts.set(c, (counts.get(c) ?? 0) + 1);
	}
	const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
	const most = top[0]?.[1] ?? 1;
	return [
		{
			name: 'countries',
			cells: top.map(([c, n]) => ({
				label: c,
				value: Math.max(20, Math.round((n / most) * 95)),
				title: `${c} · ${n} block${n === 1 ? '' : 's'} in the last 24 hours`,
			})),
		},
	];
}

/** The stream's chip: how many events, "at least 1,000" when Cloudflare's list was cut at the console's cap. */
export const eventsChip = (n: number) =>
	n >= SECURITY_EVENTS_CAP ? `at least ${SECURITY_EVENTS_CAP.toLocaleString('en-IN')} in 24 h` : `${n} in 24 h`;

/* ===== G-19 · delivery rings and the client-version honeycomb ===== */

const CHANNEL_WORDS: Record<string, string> = { sms: 'SMS', email: 'Email', whatsapp: 'WhatsApp' };

/**
 * G-19: each channel that sent anything in the window as a ring of the share that went out (sent or delivered), green
 * under 5% failed, amber under 20%, red beyond; with nothing sent, SMS and Email as empty rings.
 */
export function deliveryRings(view: OpsMessagesView, days: number): RingCard[] {
	const sent = view.channels.filter((c) => c.total > 0);
	if (!sent.length) return emptyDeliveryRings(`nothing sent in ${days} days`);
	return sent.map((c) => {
		const out = c.sent + c.delivered;
		const failed = c.failed / c.total;
		return {
			key: c.channel,
			pct: (out / c.total) * 100,
			tone: failed < 0.05 ? 'g' : failed < 0.2 ? 'a' : 'r',
			label: 'SENT',
			text: null,
			name: `${CHANNEL_WORDS[c.channel] ?? c.channel} · MSG91`,
			sub: `${out.toLocaleString('en-IN')} sent · ${c.failed.toLocaleString('en-IN')} failed`,
		};
	});
}

/** SMS and Email as empty rings ("—"), with why: nothing was sent, or the shop could not be read. */
export function emptyDeliveryRings(why: string): RingCard[] {
	return ['SMS', 'Email'].map((c) => ({
		key: c,
		pct: 0,
		tone: 'm',
		label: 'SENT',
		text: '—',
		name: `${c} · MSG91`,
		sub: why,
	}));
}

const APP_WORDS: Record<string, string> = { storefront: 'Shop', admin: 'Admin' };

/**
 * G-19's honeycomb: every build still calling in, newest first; the older the build, the hotter its cell (the newest
 * cold, the oldest red). Hovering a cell says which app, which build and how many calls.
 */
export function buildHex(view: ClientBuildsView): HexGroup[] {
	const builds = view.apps
		.flatMap((a) => a.builds.map((b) => ({ ...b, service: a.service })))
		.sort((a, b) => Date.parse(b.firstAt) - Date.parse(a.firstAt));
	const last = Math.max(1, builds.length - 1);
	return [
		{
			name: 'builds',
			cells: builds.map((b, i) => ({
				label: b.build.slice(0, 6),
				value: Math.round(20 + (68 * i) / last),
				title: `${APP_WORDS[b.service] ?? b.service} ${b.build} · ${b.requests} calls in 24 hours`,
			})),
		},
	];
}

/* ===== G-20 · the audit as a timeline ===== */

export interface TimelineDay {
	day: string;
	rows: { key: string; time: string; tone: string; text: string }[];
}
/**
 * G-20: the latest actions (seven by default) in the order they happened, under their day ("2 December"): the time,
 * a dot (red for a failed or refused action) and "action · detail".
 */
export function auditTimeline(entries: AuditEntry[], n = 7): TimelineDay[] {
	const latest = [...entries].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-n);
	const days: TimelineDay[] = [];
	for (const [i, e] of latest.entries()) {
		const at = new Date(e.at);
		const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
		const row = {
			key: `${e.at} ${i}`,
			time: at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
			tone: /fail|refused/.test(e.action) ? 'r' : '',
			text: `${e.action} · ${e.detail}`,
		};
		const last = days.at(-1);
		if (last?.day === day) last.rows.push(row);
		else days.push({ day, rows: [row] });
	}
	return days;
}

/* ===== G-24 · the cost donut and the month bars ===== */

const PART_TONES = ['c', 'v', 'p', 'g', 'a'];
/** "Dec": a billing period's month ("2026-12"). */
const monthWord = (period: string) => MONTHS[Number(period.slice(5, 7)) - 1] ?? period;
/** "$36"; "$5.04" → "$5". */
const usd = (n: number) => `$${Math.round(n)}`;

/** G-24's donut: this month by service, each a share of the month so far, largest first. */
export function costParts(view: BillingView): { parts: DonutPart[]; centre: string } {
	const total = view.month?.amount ?? 0;
	return {
		centre: view.month ? usd(total) : '—',
		parts: total
			? view.parts.map((p, i) => ({
					label: p.name,
					pct: (p.amount / total) * 100,
					tone: PART_TONES[i % PART_TONES.length] as string,
				}))
			: [],
	};
}

/** G-24's bars: the last three months and this one, each with its words ("Dec · $36"). */
export function costMonths(view: BillingView): { bins: LogBin[]; words: string[] } {
	const months = [...view.months.slice(-3), ...(view.month ? [view.month] : [])];
	return {
		bins: months.map((m) => ({ lines: m.amount, errors: 0 })),
		words: months.map((m) => `${monthWord(m.period)} · ${usd(m.amount)}`),
	};
}
