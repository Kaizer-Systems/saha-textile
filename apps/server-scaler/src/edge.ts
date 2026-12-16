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

/** Slots of 10 s, 15 minutes of them. */
export const SLOT_MS = 10_000;
export const KEPT_MS = 15 * 60_000;

interface Slot {
	start: number;
	buckets: number[];
	total: number;
	errors: number;
	copies: Map<string, number>;
}

/**
 * The edge's upstream figures per part over the last 15 minutes, in 10-second slots: p95 (the agent's latency
 * buckets, so the console and the scaler agree), server-error share, and each copy's share of requests.
 */
export class EdgeFigures {
	private readonly slots = new Map<ScalerPart, Slot[]>();

	add(hit: EdgeHit, now: number): void {
		const start = now - (now % SLOT_MS);
		const slots = this.slots.get(hit.part) ?? [];
		this.slots.set(hit.part, slots);
		let slot = slots.at(-1);
		if (!slot || slot.start !== start) {
			slot = {
				start,
				buckets: new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0),
				total: 0,
				errors: 0,
				copies: new Map(),
			};
			slots.push(slot);
			// The slot just added is always newer than the 15 minutes, so the loop stops before it.
			while ((slots[0] as Slot).start <= now - KEPT_MS) slots.shift();
		}
		slot.buckets[latencyBucketOf(hit.ms)] = (slot.buckets[latencyBucketOf(hit.ms)] as number) + 1;
		slot.total += 1;
		if (hit.error) slot.errors += 1;
		slot.copies.set(hit.copy, (slot.copies.get(hit.copy) ?? 0) + 1);
	}

	private within(part: ScalerPart, windowMs: number, now: number): Slot[] {
		return (this.slots.get(part) ?? []).filter(
			(slot) => slot.start > now - windowMs - SLOT_MS && slot.start <= now,
		);
	}

	/** p95 of upstream time over the last `windowMs`; null without requests. */
	p95(part: ScalerPart, windowMs: number, now: number): number | null {
		const merged = new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
		for (const slot of this.within(part, windowMs, now))
			slot.buckets.forEach((count, i) => (merged[i] = (merged[i] as number) + count));
		return bucketPercentile(merged, 0.95);
	}

	/** Share of server errors over the last `windowMs`, in %; null without requests. */
	errorsPct(part: ScalerPart, windowMs: number, now: number): number | null {
		const slots = this.within(part, windowMs, now);
		const total = slots.reduce((sum, slot) => sum + slot.total, 0);
		return total ? (100 * slots.reduce((sum, slot) => sum + slot.errors, 0)) / total : null;
	}

	/** Each copy's share of the part's requests over the last `windowMs`, in %, by its address. */
	shares(part: ScalerPart, windowMs: number, now: number): Map<string, number> {
		const counts = new Map<string, number>();
		let total = 0;
		for (const slot of this.within(part, windowMs, now)) {
			for (const [copy, count] of slot.copies) counts.set(copy, (counts.get(copy) ?? 0) + count);
			total += slot.total;
		}
		return new Map([...counts].map(([copy, count]) => [copy, Math.round((1000 * count) / total) / 10]));
	}
}
