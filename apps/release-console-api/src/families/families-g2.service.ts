import { Injectable } from '@nestjs/common';
import { SECURITY_EVENTS_CAP } from '@saha-textile/release-console-contracts';
import type {
	BillingView,
	BucketUsage,
	DomainsView,
	PoliciesView,
	PolicyRow,
	SecurityEvents,
	SpacesUsage,
	VendorAnswer,
} from '@saha-textile/release-console-contracts';

import { type Zone, graph, zoneOf } from '../products/cf-kit.js';
import { doAll, doGet, doSoft } from '../products/do-kit.js';
import { buckets, s3, tags } from '../products/do-services.js';
import { type ProductCtx } from '../products/kit.js';
import { ProductsService } from '../products/products.service.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

type Rec = Record<string, unknown>;
type Beat = PolicyRow['beats'][number];
type Size = Pick<BucketUsage, 'bytes' | 'objects' | 'partial' | 'error'>;

/** A bucket's size is read again after an hour at most (S3 has no size call: the console adds up its list). */
export const SIZE_MS = 60 * 60_000;
/** A listing that failed (a timeout, a refusal) is tried again after a minute, not held for the hour (review R7 L12). */
export const FAILED_SIZE_MS = 60_000;
/** Pages of 1,000 objects read per bucket at most; a larger bucket is shown as "at least". */
export const PAGE_CAP = 100;
/** The checks a policy row shows. */
export const CHECKS = 60;
const DAY_MS = 86_400_000;

/** DigitalOcean's alert types the console measures from its monitoring, and how each is worded. */
export const MEASURED: Record<string, [label: string, unit: string]> = {
	'v1/insights/droplet/cpu': ['CPU', '%'],
	'v1/insights/droplet/memory_utilization_percent': ['Memory', '%'],
	'v1/insights/droplet/disk_utilization_percent': ['Disk', '%'],
	'v1/insights/droplet/load_1': ['Load (1 min)', ''],
	'v1/insights/droplet/load_5': ['Load (5 min)', ''],
	'v1/insights/droplet/load_15': ['Load (15 min)', ''],
};

/** "5m", "10m", "30m", "1h" → seconds; 5 minutes when DigitalOcean says something else. */
export function windowSeconds(w: string): number {
	const m = /^(\d+)([mh])$/.exec(w);
	if (!m) return 300;
	return Number(m[1]) * (m[2] === 'h' ? 3600 : 60);
}

/** Each series of a monitoring answer: its labels and its points (unix seconds, value). */
export function seriesOf(body: Rec | null): { labels: Rec; points: [number, number][] }[] {
	return arr(rec(body?.['data'])['result']).map((r) => ({
		labels: rec(rec(r)['metric']),
		points: arr(rec(r)['values']).map((p) => [num(arr(p)[0]), Number(arr(p)[1])] as [number, number]),
	}));
}

/** CPU busy share between consecutive readings, from DigitalOcean's seconds per CPU mode. */
export function cpuPoints(body: Rec | null): [number, number][] {
	const all = new Map<number, number>();
	const idle = new Map<number, number>();
	for (const s of seriesOf(body))
		for (const [t, v] of s.points) {
			all.set(t, (all.get(t) ?? 0) + v);
			if (str(s.labels['mode']) === 'idle') idle.set(t, (idle.get(t) ?? 0) + v);
		}
	const times = [...all.keys()].sort((a, b) => a - b);
	return times.slice(1).flatMap((t1, i): [number, number][] => {
		const t0 = times[i] as number;
		const d = (all.get(t1) as number) - (all.get(t0) as number);
		const rest = (idle.get(t1) ?? 0) - (idle.get(t0) ?? 0);
		return d > 0 ? [[t1, Math.max(0, Math.min(100, (1 - rest / d) * 100))]] : [];
	});
}

/** A share used from a "free" series and its "size" series (memory, a file system), point by point. */
export function usedPoints(free: Rec | null, size: Rec | null, pick = (_labels: Rec) => true): [number, number][] {
	const total = new Map((seriesOf(size).find((s) => pick(s.labels))?.points ?? []).map(([t, v]) => [t, v]));
	return (seriesOf(free).find((s) => pick(s.labels))?.points ?? []).flatMap(([t, v]): [number, number][] => {
		const n = total.get(t);
		return n ? [[t, Math.max(0, Math.min(100, 100 - (v / n) * 100))]] : [];
	});
}

/**
 * A policy's checks: the window's average, worst droplet first, against its threshold, oldest first. Over it is
 * failed (the policy fires), within a tenth of it is slow (amber), a window nothing measured is none.
 */
export function policyBeats(
	points: [number, number][][],
	start: number,
	step: number,
	compare: string,
	value: number,
): Beat[] {
	return Array.from({ length: CHECKS }, (_, i): Beat => {
		const from = start + i * step;
		const averages = points.flatMap((list) => {
			const inside = list.filter(([t]) => t >= from && t < from + step).map(([, v]) => v);
			return inside.length ? [inside.reduce((a, b) => a + b, 0) / inside.length] : [];
		});
		if (!averages.length) return 'none';
		if (compare === 'LessThan') {
			const low = Math.min(...averages);
			return low < value ? 'failed' : low <= value * 1.1 ? 'slow' : 'ok';
		}
		const high = Math.max(...averages);
		return high > value ? 'failed' : high >= value * 0.9 ? 'slow' : 'ok';
	});
}

/** A dollar amount as DigitalOcean writes it ("12.34", sometimes a number). */
const dollars = (v: unknown) => {
	const n = Number(typeof v === 'number' ? v : str(v));
	return Number.isFinite(n) ? n : 0;
};

/** A product charge's short name: "Spaces Subscription" → "Spaces". */
export const serviceName = (name: string) => name.replace(/\s+(Subscription|Usage|Charges?)$/i, '').trim() || name;

/** The zone's security events of the last day, newest first (Cloudflare's firewall events; Free keeps a day). */
const EVENTS_QUERY = `query($zone: String!, $since: Time!, $until: Time!) { viewer { zones(filter: {zoneTag: $zone}) { firewallEventsAdaptive(limit: ${SECURITY_EVENTS_CAP}, filter: {datetime_geq: $since, datetime_lt: $until}, orderBy: [datetime_DESC]) { action clientCountryName clientIP clientRequestHTTPMethodName clientRequestPath datetime source description } } } }`;
/** The zone's threats count over the same day (its hourly analytics, as Cloudflare › Analytics reads it). */
const THREATS_QUERY = `query($zone: String!, $since: Time!, $until: Time!) { viewer { zones(filter: {zoneTag: $zone}) { httpRequests1hGroups(limit: 30, filter: {datetime_geq: $since, datetime_lt: $until}) { sum { threats } } } } }`;

/**
 * The R2 pictures' reads of the round of 7 December: each Spaces bucket's size (its list added up, at most hourly),
 * each DigitalOcean alert policy's last 60 checks (its metric from DigitalOcean's monitoring against its threshold),
 * the zone's security events of the last day (Cloudflare's firewall events, with its threats count), and DigitalOcean's
 * bill (its invoices and this month's preview by service). Reads only, with the console's read keys.
 */
@Injectable()
export class FamiliesG2Service {
	/** The vendors' reads; tests stand in for them. */
	s3 = (ctx: ProductCtx, path: string, region: string, bucket: string) => s3(ctx, path, region, bucket);
	bucketList = (ctx: ProductCtx) => buckets(ctx);
	doMaybe = async (key: string, path: string, field: string): Promise<Rec[]> =>
		(await doAll(path, field, key, true)) ?? [];
	doRead = (key: string, path: string): Promise<Rec> => doGet(path, key);
	doMetric = (key: string, path: string): Promise<Rec | null> => doSoft(path, key);
	cfZone = (ctx: ProductCtx): Promise<Zone> => zoneOf(ctx);
	cfGraph = (ctx: ProductCtx, query: string, variables: Record<string, unknown>) => graph(ctx, query, variables);
	now: () => number = Date.now;
	/** Each bucket's last size, and until when it stands (an hour, or a minute when its listing failed). */
	private readonly sizes = new Map<string, { until: number; size: Size }>();

	constructor(private readonly products: ProductsService) {}

	private async answer<T>(run: () => Promise<T>): Promise<VendorAnswer<T>> {
		try {
			return { state: 'ok', readAt: new Date(this.now()).toISOString(), data: await run() };
		} catch (err) {
			if (err instanceof VendorError) return { state: 'error', message: err.message };
			return { state: 'error', message: `The vendor could not be reached: ${(err as Error).message}` };
		}
	}

	/** DigitalOcean › Spaces: every bucket with its size, added up from its object list. */
	async spaces(p: string, r: string): Promise<VendorAnswer<SpacesUsage>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const [list, cdn] = await Promise.all([
				this.bucketList(ctx),
				this.doMaybe(ctx.key, '/cdn/endpoints', 'endpoints'),
			]);
			return {
				buckets: await Promise.all(
					list.map(async (b) => ({
						name: b.name,
						region: b.region,
						cdn: cdn.some((e) => str(e['origin']).startsWith(`${b.name}.`)),
						...(await this.size(ctx, b.name, b.region)),
					})),
				),
			};
		});
	}

	/** A bucket's bytes and objects, from its list a thousand at a time (at most PAGE_CAP pages), kept for an hour. */
	private async size(ctx: ProductCtx, name: string, region: string): Promise<Size> {
		const key = `${region}/${name}`;
		const kept = this.sizes.get(key);
		if (kept && this.now() < kept.until) return kept.size;
		let size: Size;
		try {
			let bytes = 0;
			let objects = 0;
			let token = '';
			let more = true;
			for (let page = 0; more && page < PAGE_CAP; page++) {
				const xml = await this.s3(
					ctx,
					`/?list-type=2&max-keys=1000${token ? `&continuation-token=${encodeURIComponent(token)}` : ''}`,
					region,
					name,
				);
				for (const item of tags(xml, 'Contents')) {
					bytes += Number(tags(item, 'Size')[0] ?? 0) || 0;
					objects += 1;
				}
				token = tags(xml, 'NextContinuationToken')[0] ?? '';
				more = tags(xml, 'IsTruncated')[0] === 'true' && !!token;
			}
			size = { bytes, objects, partial: more, error: '' };
		} catch (err) {
			size = { bytes: null, objects: null, partial: false, error: (err as Error).message };
		}
		this.sizes.set(key, { until: this.now() + (size.bytes === null ? FAILED_SIZE_MS : SIZE_MS), size });
		return size;
	}

	/**
	 * DigitalOcean › Monitoring: each alert policy with its last 60 windows measured from DigitalOcean's monitoring, for
	 * the droplets it watches (its droplets, those with its tags, or all), the worst of them in each window.
	 */
	async policies(p: string, r: string): Promise<VendorAnswer<PoliciesView>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const list = await this.doMaybe(ctx.key, '/monitoring/alerts', 'policies');
			if (!list.length) return { policies: [] };
			const droplets = await this.doMaybe(ctx.key, '/droplets', 'droplets');
			return { policies: await Promise.all(list.map((pol) => this.policy(ctx.key, pol, droplets))) };
		});
	}

	private async policy(key: string, pol: Rec, droplets: Rec[]): Promise<PolicyRow> {
		const type = str(pol['type']);
		const value = num(pol['value']);
		const compare = str(pol['compare']);
		const window = str(pol['window']);
		const ids = arr(pol['entities']).map((e) => str(e));
		const tagsOf = arr(pol['tags']).map((t) => str(t));
		const watched = ids.length
			? droplets.filter((d) => ids.includes(String(num(d['id']))))
			: tagsOf.length
				? droplets.filter((d) => arr(d['tags']).some((t) => tagsOf.includes(str(t))))
				: droplets;
		const named = [...watched.map((d) => str(d['name'])), ...tagsOf.map((t) => `tag ${t}`)];
		const alerts = rec(pol['alerts']);
		const measured = MEASURED[type];
		const [label, unit] = measured ?? [type.split('/').pop() as string, ''];
		const row = {
			uuid: str(pol['uuid']),
			description: str(pol['description']),
			rule: `${label} ${compare === 'LessThan' ? '<' : '>'} ${value}${unit} for ${window}`,
			on: (ids.length && !watched.length ? 'its droplets are gone' : named.join(', ')) || 'all droplets',
			tell: [arr(alerts['email']).length ? 'email' : '', arr(alerts['slack']).length ? 'Slack' : '']
				.filter(Boolean)
				.join(' + '),
			enabled: pol['enabled'] === true,
		};
		const none: Beat[] = Array<Beat>(CHECKS).fill('none');
		if (!measured) return { ...row, beats: none, note: 'The console does not measure this kind of alert.' };
		if (!watched.length) return { ...row, beats: none, note: 'No droplet to measure.' };
		const step = windowSeconds(window);
		const end = Math.floor(this.now() / 1000 / step) * step;
		const start = end - CHECKS * step;
		const points = await Promise.all(watched.map((d) => this.metric(key, type, num(d['id']), start, end)));
		const beats = policyBeats(points, start, step, compare, value);
		return {
			...row,
			beats,
			note: beats.every((b) => b === 'none') ? 'DigitalOcean measured nothing yet (its metrics agent).' : '',
		};
	}

	/** One droplet's points of the policy's metric between two times (unix seconds). */
	private async metric(key: string, type: string, id: number, start: number, end: number) {
		const q = `host_id=${id}&start=${start}&end=${end}`;
		const get = (name: string) => this.doMetric(key, `/monitoring/metrics/droplet/${name}?${q}`).catch(() => null);
		if (type.endsWith('/cpu')) return cpuPoints(await get('cpu'));
		if (type.endsWith('/memory_utilization_percent'))
			return usedPoints(await get('memory_available'), await get('memory_total'));
		if (type.endsWith('/disk_utilization_percent'))
			return usedPoints(
				await get('filesystem_free'),
				await get('filesystem_size'),
				(l) => str(l['mountpoint']) === '/',
			);
		return seriesOf(await get(type.split('/').pop() as string))[0]?.points ?? [];
	}

	/** Cloudflare › Security: the last day's security events on the zone, newest first, and its threats count. */
	async security(p: string, r: string): Promise<VendorAnswer<SecurityEvents>> {
		const c = await this.products.readContext(p, r, 'cloudflare');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const z = await this.cfZone(ctx);
			const vars = {
				zone: z.id,
				since: new Date(this.now() - DAY_MS).toISOString(),
				until: new Date(this.now()).toISOString(),
			};
			const [events, threats] = await Promise.all([
				this.cfGraph(ctx, EVENTS_QUERY, vars),
				this.cfGraph(ctx, THREATS_QUERY, vars),
			]);
			if (!events)
				throw new VendorError(
					'Cloudflare did not return the security events for this key (it needs Analytics read).',
					502,
				);
			const zone = (data: Rec | null) => rec(arr(rec(data?.['viewer'])['zones'])[0]);
			const hours = arr(zone(threats)['httpRequests1hGroups']).map(rec);
			return {
				zone: z.name,
				threats: threats ? hours.reduce((n, h) => n + num(rec(h['sum'])['threats']), 0) : null,
				events: arr(zone(events)['firewallEventsAdaptive'])
					.map(rec)
					.map((e) => ({
						at: str(e['datetime']),
						country: str(e['clientCountryName']),
						action: str(e['action']),
						ip: str(e['clientIP']),
						method: str(e['clientRequestHTTPMethodName']),
						path: str(e['clientRequestPath']),
						source: str(e['source']),
						rule: str(e['description']),
					})),
			};
		});
	}

	/**
	 * DigitalOcean › Certificates (G-15's rings there too): DigitalOcean's own certificates, each with its names, kind,
	 * state and expiry, in the shape Governance › Domains reads Cloudflare's edge certificates.
	 */
	async certificates(p: string, r: string): Promise<VendorAnswer<DomainsView>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => ({
			certificates: (await this.doMaybe(ctx.key, '/certificates', 'certificates')).map((x) => ({
				zone: '',
				hosts: arr(x['dns_names']).map((n) => str(n)),
				status: str(x['state']),
				issuer: str(x['type']) === 'lets_encrypt' ? 'lets_encrypt' : 'uploaded',
				expiresOn: str(x['not_after']) || null,
			})),
			hosts: [],
		}));
	}

	/**
	 * Governance › Costs: DigitalOcean's invoices (the months before) and this month's preview by service. It needs the
	 * key's billing read scope; without it DigitalOcean refuses and the screen says so.
	 */
	async costs(p: string, r: string): Promise<VendorAnswer<BillingView>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const body = await this.doRead(ctx.key, '/customers/my/invoices?per_page=12');
			const preview = rec(body['invoice_preview']);
			const uuid = str(preview['invoice_uuid']);
			const summary = uuid
				? await this.doMetric(ctx.key, `/customers/my/invoices/${uuid}/summary`).catch(() => null)
				: null;
			const parts = arr(rec(summary?.['product_charges'])['items'])
				.map(rec)
				.map((i) => ({ name: serviceName(str(i['name'])), amount: dollars(i['amount']) }))
				.filter((x) => x.amount > 0)
				.sort((a, b) => b.amount - a.amount);
			const months = arr(body['invoices'])
				.map(rec)
				.map((i) => ({ period: str(i['invoice_period']), amount: dollars(i['amount']) }))
				.filter((m) => m.period)
				.sort((a, b) => a.period.localeCompare(b.period))
				.slice(-12);
			return {
				month: uuid ? { period: str(preview['invoice_period']), amount: dollars(preview['amount']) } : null,
				parts,
				months,
			};
		});
	}
}
