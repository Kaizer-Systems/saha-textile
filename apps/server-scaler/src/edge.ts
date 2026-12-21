import { LATENCY_BUCKETS_MS, bucketPercentile, latencyBucketOf } from '@saha-textile/release-console-contracts';
import { edgeUpstreamLineSchema, type ScalerPart } from '@saha-textile/release-console-contracts/scaler';

/** One upstream request as the scaler counts it. */
export interface EdgeHit {
	part: ScalerPart;
	/** The copy that answered: its private address and port. */
	copy: string;
	/** Upstream time, every try added up, in ms. */
	ms: number;
	/** The answer was a server error (5xx). */
	error: boolean;
}

/** The edge's upstream names (edge.conf.template) and the parts they are. */
const PART_OF_UPSTREAM: Readonly<Record<string, ScalerPart>> = { storefront: 'shop', api: 'api', admin: 'admin' };

/**
 * One syslog datagram from the edge (`<190>Dec 16 06:00:00 edge_upstream: {…}`, log_format `edge_upstream`): the
 * request it names, or null for anything else (a line cut short, another upstream, no time).
 */
export function parseEdgeDatagram(text: string): EdgeHit | null {
	const start = text.indexOf('{');
	if (start < 0) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(text.slice(start));
	} catch {
		return null;
	}
	const line = edgeUpstreamLineSchema.safeParse(raw);
	if (!line.success) return null;
	const part = PART_OF_UPSTREAM[line.data.part];
	const last = (list: string): string => list.slice(list.lastIndexOf(',') + 1).trim();
	const copy = last(line.data.copy);
	const seconds = line.data.seconds
		.split(',')
		.map((value) => Number(value.trim()))
		.filter((value) => Number.isFinite(value));
	if (!part || !copy || seconds.length === 0) return null;
	const status = Number(last(line.data.upstream_status));
	return {
		part,
		copy,
		ms: Math.round(seconds.reduce((sum, value) => sum + value, 0) * 1000),
		error: (Number.isFinite(status) ? status : line.data.status) >= 500,
	};
}

/** What the edge measured of one copy over a window. */
export interface CopyFigures {
	/** Its share of the part's requests, in %. */
	sharePct: number;
	/** p95 of its upstream time, in ms. */
	p95Ms: number | null;
	/** Share of its answers that were server errors, in %. */
	errorsPct: number;
	/** Requests it had open at once: the average over the last minute, and the most in the last 5 minutes. */
	open: number;
	openPeak: number;
}

/** Slots of 10 s, 15 minutes of them. */
export const SLOT_MS = 10_000;
export const KEPT_MS = 15 * 60_000;

interface Counts {
	buckets: number[];
	total: number;
	errors: number;
}
interface Slot extends Counts {
	start: number;
	copies: Map<string, Counts>;
}
const noCounts = (): Counts => ({
	buckets: new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0),
	total: 0,
	errors: 0,
});
const count = (counts: Counts, hit: EdgeHit): void => {
	const bucket = latencyBucketOf(hit.ms);
	counts.buckets[bucket] = (counts.buckets[bucket] as number) + 1;
	counts.total += 1;
	if (hit.error) counts.errors += 1;
};
const together = (all: readonly Counts[]): Counts => {
	const sum = noCounts();
	for (const one of all) {
		one.buckets.forEach((n, i) => (sum.buckets[i] = (sum.buckets[i] as number) + n));
		sum.total += one.total;
		sum.errors += one.errors;
	}
	return sum;
};

/** The seconds a copy's open requests are kept for: 5 minutes. */
const OPEN_SECONDS = 300;

/**
 * How many requests a copy had open, second by second, over the last 5 minutes. The edge names a request once it is
 * answered, with the time it took, so each one counts for every whole second it was open at. A request still open
 * counts when it ends.
 */
class OpenBySecond {
	private readonly second = new Array<number>(OPEN_SECONDS).fill(-1);
	private readonly open = new Array<number>(OPEN_SECONDS).fill(0);

	add(ms: number, now: number): void {
		const last = Math.floor(now / 1000);
		for (let at = Math.max(Math.floor((now - ms) / 1000) + 1, last - OPEN_SECONDS + 1); at <= last; at++) {
			const i = at % OPEN_SECONDS;
			if (this.second[i] !== at) {
				this.second[i] = at;
				this.open[i] = 0;
			}
			this.open[i] = (this.open[i] as number) + 1;
		}
	}

	/** Open requests at each of the last `seconds` whole seconds that had any. */
	private during(seconds: number, now: number): number[] {
		const last = Math.floor(now / 1000);
		return this.open.filter((_, i) => {
			const at = this.second[i] as number;
			return at > last - seconds && at <= last;
		});
	}

	average(seconds: number, now: number): number {
		return Math.round((10 * this.during(seconds, now).reduce((sum, n) => sum + n, 0)) / seconds) / 10;
	}

	peak(now: number): number {
		return Math.max(0, ...this.during(OPEN_SECONDS, now));
	}
}

/**
 * The edge's upstream figures per part over the last 15 minutes, in 10-second slots: p95 (the agent's latency
 * buckets, so the console and the scaler agree), server-error share, and each copy's own share, p95, errors and open
 * requests.
 */
export class EdgeFigures {
	private readonly slots = new Map<ScalerPart, Slot[]>();
	/** Each copy's open requests, by its address; one that left the 15 minutes is forgotten with its last slot. */
	private readonly opened = new Map<string, OpenBySecond>();

	add(hit: EdgeHit, now: number): void {
		const start = now - (now % SLOT_MS);
		const slots = this.slots.get(hit.part) ?? [];
		this.slots.set(hit.part, slots);
		let slot = slots.at(-1);
		if (!slot || slot.start !== start) {
			slot = { start, copies: new Map(), ...noCounts() };
			slots.push(slot);
			// The slot just added is always newer than the 15 minutes, so the loop stops before it.
			while ((slots[0] as Slot).start <= now - KEPT_MS) slots.shift();
			this.forgetGoneCopies();
		}
		const own = slot.copies.get(hit.copy) ?? noCounts();
		slot.copies.set(hit.copy, own);
		count(slot, hit);
		count(own, hit);
		const open = this.opened.get(hit.copy) ?? new OpenBySecond();
		this.opened.set(hit.copy, open);
		open.add(hit.ms, now);
	}

	/** A replaced copy's address never comes back: its seconds go once no slot names it. */
	private forgetGoneCopies(): void {
		const named = new Set([...this.slots.values()].flatMap((slots) => slots.flatMap((s) => [...s.copies.keys()])));
		for (const copy of this.opened.keys()) if (!named.has(copy)) this.opened.delete(copy);
	}

	private within(part: ScalerPart, windowMs: number, now: number): Slot[] {
		return (this.slots.get(part) ?? []).filter(
			(slot) => slot.start > now - windowMs - SLOT_MS && slot.start <= now,
		);
	}

	/** p95 of upstream time over the last `windowMs`; null without requests. */
	p95(part: ScalerPart, windowMs: number, now: number): number | null {
		return bucketPercentile(together(this.within(part, windowMs, now)).buckets, 0.95);
	}

	/** Share of server errors over the last `windowMs`, in %; null without requests. */
	errorsPct(part: ScalerPart, windowMs: number, now: number): number | null {
		const { total, errors } = together(this.within(part, windowMs, now));
		return total ? (100 * errors) / total : null;
	}

	/** Each copy's own figures over the last `windowMs`, by its address; a copy without requests is not in the map. */
	copies(part: ScalerPart, windowMs: number, now: number): Map<string, CopyFigures> {
		const slots = this.within(part, windowMs, now);
		const { total } = together(slots);
		return new Map(
			[...new Set(slots.flatMap((slot) => [...slot.copies.keys()]))].map((copy): [string, CopyFigures] => {
				const own = together(slots.flatMap((slot) => slot.copies.get(copy) ?? []));
				const open = this.opened.get(copy) as OpenBySecond;
				return [
					copy,
					{
						sharePct: Math.round((1000 * own.total) / total) / 10,
						p95Ms: bucketPercentile(own.buckets, 0.95),
						errorsPct: Math.round((10_000 * own.errors) / own.total) / 100,
						open: open.average(60, now),
						openPeak: open.peak(now),
					},
				];
			}),
		);
	}
}
