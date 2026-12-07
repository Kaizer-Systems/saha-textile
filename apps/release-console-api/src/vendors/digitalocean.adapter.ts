import {
	type CloudAccount,
	type DoCatalog,
	type DoImage,
	type DoProject,
	type DoRegion,
	type DoSize,
	type DoSshKey,
	type DoVolume,
	type DoVpc,
	type Droplet,
	type ImageKind,
	sizeFamily,
} from '@saha-textile/release-console-contracts';

import { VendorError, arr, getJson, num, rec, str } from './http.js';

const API = 'https://api.digitalocean.com/v2';
/** At most this many pages of 200 per list (the Marketplace is the long one). */
const MAX_PAGES = 8;

/** The cloud slot's shape. DigitalOcean fills it today; AWS, Google Cloud or Azure adapters later. */
export interface CloudAdapter {
	servers(key: string): Promise<Droplet[]>;
	account(key: string): Promise<CloudAccount>;
	catalog(key: string): Promise<DoCatalog>;
}

export function toDroplet(d: unknown): Droplet {
	const r = rec(d);
	const v4 = arr(rec(r['networks'])['v4']).map(rec);
	const pub = v4.find((n) => n['type'] === 'public') ?? v4[0];
	return {
		id: num(r['id']),
		name: str(r['name']),
		status: str(r['status']),
		region: str(rec(r['region'])['slug']),
		size: str(r['size_slug']),
		vcpus: num(r['vcpus']),
		memoryMb: num(r['memory']),
		diskGb: num(r['disk']),
		ipv4: pub ? str(pub['ip_address']) || null : null,
		tags: arr(r['tags']).map((t) => str(t)),
		createdAt: str(r['created_at']),
	};
}

export function toRegion(v: unknown): DoRegion {
	const r = rec(v);
	return {
		slug: str(r['slug']),
		name: str(r['name']),
		available: r['available'] === true,
		sizes: arr(r['sizes']).map((s) => str(s)),
		features: arr(r['features']).map((s) => str(s)),
	};
}

export function toSize(v: unknown): DoSize {
	const r = rec(v);
	const slug = str(r['slug']);
	return {
		slug,
		description: str(r['description']),
		family: sizeFamily(slug),
		memoryMb: num(r['memory']),
		vcpus: num(r['vcpus']),
		diskGb: num(r['disk']),
		transferTb: num(r['transfer']),
		priceMonthly: num(r['price_monthly']),
		priceHourly: num(r['price_hourly']),
		regions: arr(r['regions']).map((s) => str(s)),
		available: r['available'] === true,
	};
}

/** An image as DigitalOcean lists it; `kind` from which list it came from and its own type. */
export function toImage(v: unknown, from: 'os' | 'app' | 'private', of: string | null = null): DoImage {
	const r = rec(v);
	const type = str(r['type']).toLowerCase();
	const kind: ImageKind =
		from !== 'private' ? from : type === 'custom' ? 'custom' : type === 'backup' ? 'backup' : 'snapshot';
	return {
		id: num(r['id']),
		slug: str(r['slug']) || null,
		name: str(r['name']),
		distribution: str(r['distribution']),
		kind: of ? 'backup' : kind,
		regions: arr(r['regions']).map((s) => str(s)),
		minDiskGb: num(r['min_disk_size']),
		sizeGb: typeof r['size_gigabytes'] === 'number' ? r['size_gigabytes'] : null,
		createdAt: str(r['created_at']),
		of,
	};
}

export function toSshKey(v: unknown): DoSshKey {
	const r = rec(v);
	return { id: num(r['id']), name: str(r['name']), fingerprint: str(r['fingerprint']) };
}

export function toVpc(v: unknown): DoVpc {
	const r = rec(v);
	return {
		id: str(r['id']),
		name: str(r['name']),
		region: str(r['region']),
		ipRange: str(r['ip_range']),
		isDefault: r['default'] === true,
	};
}

/** A volume as DigitalOcean lists it (the console's own server attaches its volume by name). */
export function toVolume(v: unknown): DoVolume {
	const r = rec(v);
	return {
		id: str(r['id']),
		name: str(r['name']),
		region: str(rec(r['region'])['slug']),
		sizeGb: num(r['size_gigabytes']),
		dropletIds: arr(r['droplet_ids']).map(num),
	};
}

export function toProject(v: unknown): DoProject {
	const r = rec(v);
	return { id: str(r['id']), name: str(r['name']), isDefault: r['is_default'] === true };
}

/**
 * DigitalOcean's 403 is its own refusal, in its own words: with a full-access key it refuses some reads for the whole
 * account (seen 7 Dec 2026: volumes refused, every other list read, while the organisation's balance was overdue), so
 * the words never blame the key (owner, 7 Dec 2026).
 */
export const ACCOUNT_REFUSAL =
	'DigitalOcean refuses some reads for the whole account, for example while a balance is overdue (Billing in DigitalOcean); the key is not the cause when its other reads work.';

function refuse(status: number, body: unknown = null): never {
	if (status === 401)
		throw new VendorError('DigitalOcean refused the key (401). Check it on the Connections screen.', 401);
	const said = str(rec(body)['message']);
	if (status === 403)
		throw new VendorError(
			`DigitalOcean refused this read for the account (403${said ? `: ${said}` : ''}). ${ACCOUNT_REFUSAL}`,
			403,
		);
	throw new VendorError(`DigitalOcean answered ${status}.`, status);
}

async function read(path: string, key: string): Promise<unknown> {
	const a = await getJson(`${API}${path}`, key);
	if (a.status >= 400) refuse(a.status, a.body);
	return a.body;
}

/** Every page of one list (200 a page), following DigitalOcean's own `links.pages.next`. */
export async function readAll(path: string, field: string, key: string, maxPages = MAX_PAGES): Promise<unknown[]> {
	const out: unknown[] = [];
	let url: string | null = `${API}${path}${path.includes('?') ? '&' : '?'}per_page=200`;
	for (let page = 0; url && page < maxPages; page++) {
		const a = await getJson(url, key);
		if (a.status >= 400) refuse(a.status, a.body);
		const body = rec(a.body);
		out.push(...arr(body[field]));
		const next = str(rec(rec(body['links'])['pages'])['next']);
		url = next.startsWith(`${API}/`) ? next : null;
	}
	return out;
}

/** The create steps' words for lists that stay empty: the account's refusal, then any list that did not answer. */
export function whyMissing(missing: string[], refused: string[], answered: number): string | null {
	if (missing.length === 0) return null;
	const other = missing.filter((m) => !refused.includes(m));
	const words: string[] = [];
	if (refused.length)
		words.push(
			answered > 0
				? `DigitalOcean refused to list ${refused.join(', ')} for this account, while the key read the rest, so the key itself is working. DigitalOcean refuses reads like these for the whole account, for example while a balance is overdue (Billing in DigitalOcean).`
				: `DigitalOcean refused to list ${refused.join(', ')}.`,
		);
	if (other.length) words.push(`DigitalOcean did not answer for ${other.join(', ')}.`);
	return `${words.join(' ')} Those choices stay empty until it does.`;
}

export const digitalOceanAdapter: CloudAdapter = {
	async servers(key) {
		return arr(rec(await read('/droplets?per_page=200', key))['droplets']).map(toDroplet);
	},
	async account(key) {
		const account = rec(rec(await read('/account', key))['account']);
		const balance = await read('/customers/my/balance', key).then(rec, () => null);
		return {
			team: str(rec(account['team'])['name']) || str(account['email']),
			status: str(account['status']),
			dropletLimit: num(account['droplet_limit']),
			monthToDateUsage: balance ? str(balance['month_to_date_usage']) || null : null,
			accountBalance: balance ? str(balance['account_balance']) || null : null,
		};
	},
	/**
	 * Everything the create steps choose from. A list DigitalOcean refuses or does not answer is named in `missing`, and
	 * `missingWhy` says why in words: refused (403) while other lists read is the account, not the key. A refused key
	 * (401) still fails the whole read.
	 */
	async catalog(key) {
		const missing: string[] = [];
		const refused: string[] = [];
		let answered = 0;
		const soft = async <T>(name: string, work: Promise<T[]>): Promise<T[]> => {
			try {
				const got = await work;
				answered++;
				return got;
			} catch (err) {
				if (err instanceof VendorError && err.status === 401) throw err;
				missing.push(name);
				if (err instanceof VendorError && err.status === 403) refused.push(name);
				return [];
			}
		};
		const [regions, sizes, os, apps, own, sshKeys, vpcs, projects, droplets, volumes] = await Promise.all([
			soft(
				'regions',
				readAll('/regions', 'regions', key).then((l) => l.map(toRegion)),
			),
			soft(
				'sizes',
				readAll('/sizes', 'sizes', key).then((l) => l.map(toSize)),
			),
			soft(
				'OS images',
				readAll('/images?type=distribution', 'images', key).then((l) => l.map((i) => toImage(i, 'os'))),
			),
			soft(
				'Marketplace images',
				readAll('/images?type=application', 'images', key).then((l) => l.map((i) => toImage(i, 'app'))),
			),
			soft(
				'your images and snapshots',
				readAll('/images?private=true', 'images', key).then((l) => l.map((i) => toImage(i, 'private'))),
			),
			soft(
				'SSH keys',
				readAll('/account/keys', 'ssh_keys', key).then((l) => l.map(toSshKey)),
			),
			soft(
				'VPCs',
				readAll('/vpcs', 'vpcs', key).then((l) => l.map(toVpc)),
			),
			soft(
				'projects',
				readAll('/projects', 'projects', key).then((l) => l.map(toProject)),
			),
			soft(
				'droplets',
				readAll('/droplets', 'droplets', key).then((l) => l.map(rec)),
			),
			soft(
				'volumes',
				readAll('/volumes', 'volumes', key).then((l) => l.map(toVolume)),
			),
		]);
		const withBackups = droplets.filter((d) => arr(d['backup_ids']).length > 0);
		const backups = (
			await Promise.all(
				withBackups.map((d) =>
					soft(
						`backups of ${str(d['name'])}`,
						readAll(`/droplets/${num(d['id'])}/backups`, 'backups', key).then((l) =>
							l.map((b) => toImage(b, 'private', str(d['name']))),
						),
					),
				),
			)
		).flat();
		const images = [...os, ...apps, ...own, ...backups].filter((i) => i.id > 0);
		return {
			regions,
			sizes,
			images,
			sshKeys,
			vpcs,
			projects,
			volumes,
			missing,
			missingWhy: whyMissing(missing, refused, answered),
		};
	},
};
