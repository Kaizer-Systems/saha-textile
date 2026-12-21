/**
 * DigitalOcean › Droplets › create (Safe Releases Brief v7, screens-do.js): the live lists the seven
 * steps choose from, the choices themselves, the exact request the console sends and what it costs.
 * Lists and prices are read from DigitalOcean each time the steps open; nothing here is a price list.
 */
import { z } from 'zod';

import { vendorAnswer } from './projects.js';

/** How DigitalOcean groups sizes on its own create page, from the size's slug. */
export const SIZE_FAMILIES = [
	'regular',
	'amd',
	'intel',
	'v5shared',
	'v5general',
	'general',
	'cpu',
	'memory',
	'storage',
	'gpu',
	'other',
] as const;
export const sizeFamilySchema = z.enum(SIZE_FAMILIES);
export type SizeFamily = z.infer<typeof sizeFamilySchema>;

export const SIZE_FAMILY_NAMES: Record<SizeFamily, string> = {
	regular: 'Basic · Regular',
	amd: 'Basic · Premium AMD',
	intel: 'Basic · Premium Intel',
	v5shared: 'v5 Shared (build your own)',
	v5general: 'v5 General Purpose (build your own)',
	general: 'General Purpose',
	cpu: 'CPU-Optimized',
	memory: 'Memory-Optimized',
	storage: 'Storage-Optimized',
	gpu: 'GPU',
	other: 'Other',
};

/** Shared CPU (Basic) or dedicated CPU, as DigitalOcean splits them. */
export const SHARED_FAMILIES: readonly SizeFamily[] = ['regular', 'amd', 'intel'];
export const DEDICATED_FAMILIES: readonly SizeFamily[] = ['general', 'cpu', 'memory', 'storage'];
/** DigitalOcean's newer configuration: vCPU, memory and boot disk chosen apart (s5-, g5- sizes). */
export const V5_FAMILIES: readonly SizeFamily[] = ['v5shared', 'v5general'];

export function sizeFamily(slug: string): SizeFamily {
	if (/^gpu-/.test(slug)) return 'gpu';
	if (/^s5-/.test(slug)) return 'v5shared';
	if (/^g5-/.test(slug)) return 'v5general';
	if (/^s-.*-amd$/.test(slug)) return 'amd';
	if (/^s-.*-intel$/.test(slug)) return 'intel';
	if (/^s-/.test(slug)) return 'regular';
	if (/^gd?-/.test(slug)) return 'general';
	if (/^c2?-/.test(slug)) return 'cpu';
	if (/^m\d?-/.test(slug)) return 'memory';
	if (/^so(1_5)?-/.test(slug)) return 'storage';
	return 'other';
}

export const doRegionSchema = z.object({
	slug: z.string(),
	name: z.string(),
	available: z.boolean(),
	sizes: z.array(z.string()),
	features: z.array(z.string()),
});
export type DoRegion = z.infer<typeof doRegionSchema>;

export const doSizeSchema = z.object({
	slug: z.string(),
	description: z.string(),
	family: sizeFamilySchema,
	memoryMb: z.number(),
	vcpus: z.number(),
	diskGb: z.number(),
	transferTb: z.number(),
	priceMonthly: z.number(),
	priceHourly: z.number(),
	regions: z.array(z.string()),
	available: z.boolean(),
});
export type DoSize = z.infer<typeof doSizeSchema>;

/** The image tabs on DigitalOcean's create page. */
export const IMAGE_KINDS = ['os', 'app', 'custom', 'snapshot', 'backup'] as const;
export const imageKindSchema = z.enum(IMAGE_KINDS);
export type ImageKind = z.infer<typeof imageKindSchema>;
export const IMAGE_KIND_NAMES: Record<ImageKind, string> = {
	os: 'OS',
	app: 'Marketplace',
	custom: 'Custom images',
	snapshot: 'Snapshots',
	backup: 'Backups',
};

export const doImageSchema = z.object({
	id: z.number().int(),
	slug: z.string().nullable(),
	name: z.string(),
	distribution: z.string(),
	kind: imageKindSchema,
	regions: z.array(z.string()),
	minDiskGb: z.number(),
	sizeGb: z.number().nullable(),
	createdAt: z.string(),
	/** For a backup: the droplet it belongs to. */
	of: z.string().nullable(),
});
export type DoImage = z.infer<typeof doImageSchema>;

export const doSshKeySchema = z.object({ id: z.number().int(), name: z.string(), fingerprint: z.string() });
export type DoSshKey = z.infer<typeof doSshKeySchema>;

export const doVpcSchema = z.object({
	id: z.string(),
	name: z.string(),
	region: z.string(),
	ipRange: z.string(),
	isDefault: z.boolean(),
});
export type DoVpc = z.infer<typeof doVpcSchema>;

export const doProjectSchema = z.object({ id: z.string(), name: z.string(), isDefault: z.boolean() });
export type DoProject = z.infer<typeof doProjectSchema>;

/** A block storage volume on the account (the console's own server attaches its volume by name). */
export const doVolumeSchema = z.object({
	id: z.string(),
	name: z.string(),
	region: z.string(),
	sizeGb: z.number(),
	dropletIds: z.array(z.number().int()),
});
export type DoVolume = z.infer<typeof doVolumeSchema>;

/** Everything the seven steps choose from, read together when they open. */
export const doCatalogSchema = z.object({
	regions: z.array(doRegionSchema),
	sizes: z.array(doSizeSchema),
	images: z.array(doImageSchema),
	sshKeys: z.array(doSshKeySchema),
	vpcs: z.array(doVpcSchema),
	projects: z.array(doProjectSchema),
	/** The account's volumes (absent from an older console API). */
	volumes: z.array(doVolumeSchema).optional(),
	/** Lists DigitalOcean refused or could not answer, named so the step can say why it is empty. */
	missing: z.array(z.string()),
	/**
	 * Why, in words the step shows: a 403 while other lists read is DigitalOcean refusing the account (for example an
	 * overdue balance), not the key (owner, 7 Dec 2026). Absent from an older console API.
	 */
	missingWhy: z.string().nullable().optional(),
});
export type DoCatalog = z.infer<typeof doCatalogSchema>;
export const doCatalogAnswerSchema = vendorAnswer(doCatalogSchema);

export const BACKUP_PLANS = ['off', 'weekly', 'daily'] as const;
export type BackupPlan = (typeof BACKUP_PLANS)[number];
/** DigitalOcean's backup window: a weekday (weekly plan) and the 4-hour window's start hour, in UTC. */
export const BACKUP_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export const BACKUP_HOURS = [0, 4, 8, 12, 16, 20] as const;
/** DigitalOcean's published backup prices, a share of the droplet's own price (not in its API). */
export const BACKUP_SHARE: Record<BackupPlan, number> = { off: 0, weekly: 0.2, daily: 0.3 };
/** DigitalOcean's published block storage price, per GiB a month (not in its API). */
export const VOLUME_PRICE_PER_GB = 0.1;

const dropletName = z.string().regex(/^[a-zA-Z0-9.-]{1,63}$/, 'Letters, digits, dots and hyphens only.');
const volumeName = z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/, 'Lower-case letters, digits and hyphens only.');
const tagName = z.string().regex(/^[a-zA-Z0-9_:-]{1,255}$/, 'Letters, digits, _, : and - only.');

/** What the seven steps hold. */
export const dropletDraftSchema = z.object({
	environment: z.string().min(1),
	region: z.string().min(2),
	/** `null`: the region's default VPC. */
	vpcId: z.string().nullable(),
	imageKind: imageKindSchema,
	/** A slug for public images, a numeric id for snapshots, backups and custom images. */
	image: z.union([z.string().min(1), z.number().int()]),
	sizeFamily: sizeFamilySchema,
	size: z.string().min(1),
	volumeGb: z.number().int().min(0).max(16384),
	volumeFormat: z.enum(['ext4', 'xfs', 'none']),
	/** An existing volume to attach by name, made with `volumeGb` only when missing (the console's own server). */
	volumeName: volumeName.nullable().optional(),
	/** One server of the environment's layout (docker/production/layouts/<environment>.yaml), made by this create. */
	layoutServer: z
		.string()
		.regex(/^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/)
		.nullable()
		.optional(),
	backups: z.enum(BACKUP_PLANS),
	backupWeekday: z.enum(BACKUP_WEEKDAYS),
	backupHour: z.union(BACKUP_HOURS.map((h) => z.literal(h)) as [z.ZodLiteral<0>, ...z.ZodLiteral<number>[]]),
	sshKeyIds: z.array(z.number().int()).max(20),
	/**
	 * A public IPv4 address (DigitalOcean's `public_networking`; owner, 7 Dec 2026: optional, as its own page has it).
	 * Without it the droplet has no public address at all, IPv6 included, and none can be added later.
	 */
	ipv4: z.boolean().default(true),
	ipv6: z.boolean(),
	monitoring: z.boolean(),
	agent: z.boolean(),
	firstBoot: z.boolean(),
	quantity: z.number().int().min(1).max(10),
	names: z.array(dropletName).min(1).max(10),
	tags: z.array(tagName).max(20),
	projectId: z.string().nullable(),
});
export type DropletDraft = z.infer<typeof dropletDraftSchema>;

/** One server per environment, as `pnpm server:create` makes it (scripts/server/servers.mjs). */
export const SERVER_REGION = 'blr1';
export const SERVER_IMAGE = 'ubuntu-26-04-x64';
/**
 * The Release Console's own server (tools brief, approved 7 Dec 2026): made from Create droplet as a third choice
 * beside the environments, on the $6 plan (owner, 6 Dec: $12 later), with the console's volume and its own
 * first-boot file (docker/release-console/first-boot.yaml, scripts/release-console/tools-first-boot.mjs).
 */
export const TOOLS_ENVIRONMENT = 'tools';
export const TOOLS_VOLUME = 'saha-textile-release-console-data';
/**
 * The Release Console's own Infisical project (owner, 7 Dec 2026): /tools and /release-console, read by the tools
 * deploy's identity (docker/infisical/variable-names.json, tier `tools`). Not secret.
 */
export const TOOLS_INFISICAL = { project: 'saha-textile-tools', environment: 'prod' } as const;
/** The console's volume, made this big only when DigitalOcean has none ($1.00 a month). */
export const TOOLS_VOLUME_GB = 10;
/** Staging's size, which any other environment not listed below starts from too. */
const STAGING_SIZE = 's-2vcpu-4gb';
/**
 * The size each environment's server is created at. Production is made small and then resized (droplet brief SC1, owner
 * 12 Dec 2026): a disk can grow but never shrink, so its 80 GB disk keeps the way back to the smaller plan open.
 */
export const SERVER_SIZES: Record<string, string> = {
	production: STAGING_SIZE,
	staging: STAGING_SIZE,
	development: STAGING_SIZE,
	[TOOLS_ENVIRONMENT]: 's-1vcpu-1gb',
};

/** What a server made at SERVER_SIZES is resized to before it takes visitors, CPU and RAM only (SC1). */
export const RUN_SIZES: Record<string, string> = { production: 's-4vcpu-8gb' };

/** The plan a server that runs at `size` is made at: the size itself, or the smaller one SC1 starts production from. */
export function createSizeOf(environment: string, size: string): string {
	return size === RUN_SIZES[environment] ? (SERVER_SIZES[environment] as string) : size;
}

/** The agreed setup for a project's environment server; every step starts from it. */
export function serverDraftOf(projectId: string, environment: string): DropletDraft {
	const name = `${projectId}-${environment}`;
	const size = SERVER_SIZES[environment] ?? STAGING_SIZE;
	const tools = environment === TOOLS_ENVIRONMENT;
	return {
		environment,
		region: SERVER_REGION,
		vpcId: null,
		imageKind: 'os',
		image: SERVER_IMAGE,
		sizeFamily: sizeFamily(size),
		size,
		volumeGb: tools ? TOOLS_VOLUME_GB : 0,
		volumeFormat: 'ext4',
		volumeName: tools ? TOOLS_VOLUME : null,
		backups: 'off',
		backupWeekday: 'SUN',
		backupHour: 20,
		sshKeyIds: [],
		ipv4: true,
		ipv6: true,
		monitoring: true,
		agent: true,
		firstBoot: true,
		quantity: 1,
		names: [name],
		tags: [projectId, name],
		projectId: null,
	};
}

/** A layout server as its layout file names it (scripts/deploy/layout/layout.mjs): where, how big, its volume. */
export interface LayoutServerEntry {
	region: string;
	size: string;
	volume?: number;
}

/**
 * One of a layout's servers, preset from the layout: `<project>-<environment>-<server>`, its region and size, its
 * volume (`<name>-data`, the layout's GB) and the tags the layout finds it by (Run › Layout's droplet check). A server
 * the layout runs at production's size is made at the smaller one and resized, so its disk stays small too (SC1).
 */
export function layoutServerDraftOf(
	projectId: string,
	environment: string,
	server: string,
	entry: LayoutServerEntry,
): DropletDraft {
	const name = `${projectId}-${environment}-${server}`;
	const size = createSizeOf(environment, entry.size);
	return {
		...serverDraftOf(projectId, environment),
		region: entry.region,
		size,
		sizeFamily: sizeFamily(size),
		volumeGb: entry.volume ?? 0,
		layoutServer: server,
		names: [name],
		tags: [projectId, `${projectId}-${environment}`, name],
	};
}

/** The names for `quantity` droplets: the first name, then -2, -3 … */
export function namesFor(first: string, quantity: number): string[] {
	return Array.from({ length: quantity }, (_, n) => (n === 0 ? first : `${first}-${n + 1}`));
}

/** The first-boot file's place in the request: the Mac fills it in at create time, never the browser. */
export const FIRST_BOOT_MARK = '(docker/production/first-boot.yaml, filled in on this Mac when you create)';

/** POST /v2/droplets, exactly as the console sends it (the first-boot file shown by its mark). */
export function dropletRequestOf(d: DropletDraft): Record<string, unknown> {
	const body: Record<string, unknown> = d.quantity === 1 ? { name: d.names[0] } : { names: d.names };
	Object.assign(body, {
		region: d.region,
		size: d.size,
		image: d.image,
		ssh_keys: d.sshKeyIds,
		backups: d.backups !== 'off',
		ipv6: d.ipv4 && d.ipv6,
		monitoring: d.monitoring,
		with_droplet_agent: d.agent,
		tags: d.tags,
	});
	if (d.backups !== 'off')
		body['backup_policy'] =
			d.backups === 'weekly'
				? { plan: 'weekly', weekday: d.backupWeekday, hour: d.backupHour }
				: { plan: 'daily', hour: d.backupHour };
	if (!d.ipv4) body['public_networking'] = false;
	if (d.vpcId) body['vpc_uuid'] = d.vpcId;
	if (d.volumeName) body['volumes'] = [`(the volume ${d.volumeName}, found or made just before)`];
	else if (d.volumeGb > 0) body['volumes'] = ['(the volume created just before)'];
	if (d.firstBoot) body['user_data'] = FIRST_BOOT_MARK;
	return body;
}

export interface DropletCost {
	droplet: number;
	backups: number;
	volume: number;
	/** One droplet with its extras, a month. */
	each: number;
	/** All of them, a month. */
	total: number;
	/** All droplets, an hour (droplet price only). */
	hourly: number;
}

/** The volume a draft attaches by name, when the account has it already. */
export function namedVolume(d: DropletDraft, c: Pick<DoCatalog, 'volumes'>): DoVolume | undefined {
	return d.volumeName ? (c.volumes ?? []).find((v) => v.name === d.volumeName) : undefined;
}

/** `found`: the draft's named volume exists already, so it costs nothing new. */
export function dropletCost(d: DropletDraft, size: DoSize | undefined, found = false): DropletCost {
	const droplet = size?.priceMonthly ?? 0;
	const backups = droplet * BACKUP_SHARE[d.backups];
	const volume = found ? 0 : d.volumeGb * VOLUME_PRICE_PER_GB;
	const each = droplet + backups + volume;
	return { droplet, backups, volume, each, total: each * d.quantity, hourly: (size?.priceHourly ?? 0) * d.quantity };
}

/** Why the draft cannot be created yet, in the order of the steps; empty when it can. */
export function draftProblems(d: DropletDraft, c: DoCatalog): string[] {
	const out: string[] = [];
	const region = c.regions.find((r) => r.slug === d.region);
	if (!region) out.push('Region: choose a region.');
	else if (!region.available) out.push(`Region: ${region.name} takes no new droplets right now.`);
	const image = c.images.find((i) => (typeof d.image === 'number' ? i.id === d.image : i.slug === d.image));
	if (!image) out.push('Image: choose an image.');
	else if (region && image.regions.length && !image.regions.includes(region.slug))
		out.push(`Image: ${image.distribution} ${image.name} is not in ${region.name}.`);
	const size = c.sizes.find((s) => s.slug === d.size);
	if (!size) out.push('Size: choose a size.');
	else {
		if (region && !size.regions.includes(region.slug))
			out.push(`Size: ${size.slug} is not offered in ${region.name}.`);
		if (image && size.diskGb < image.minDiskGb)
			out.push(
				`Size: the image needs at least ${image.minDiskGb} GB of disk; ${size.slug} has ${size.diskGb} GB.`,
			);
	}
	const named = namedVolume(d, c);
	if (named && region && named.region !== region.slug)
		out.push(
			`Volume: ${named.name} is in ${named.region.toUpperCase()}; a volume cannot change region. Pick ${named.region.toUpperCase()} or make the server there.`,
		);
	else if (named && named.dropletIds.length) out.push(`Volume: ${named.name} is attached to another droplet.`);
	if (d.sshKeyIds.length === 0) out.push('Sign-in: pick at least one SSH key.');
	// An environment's own server points the shop's names at its public IPv4 address (the create job's DNS step).
	if (!d.ipv4 && !d.layoutServer && d.environment !== TOOLS_ENVIRONMENT)
		out.push("Network: the shop's server needs its public IPv4 address: Cloudflare reaches the shop through it.");
	if (d.names.length !== d.quantity) out.push('Name: one name per droplet.');
	const parsed = dropletDraftSchema.safeParse(d);
	if (!parsed.success) for (const issue of parsed.error.issues) out.push(`${issue.path.join('.')}: ${issue.message}`);
	return out;
}
