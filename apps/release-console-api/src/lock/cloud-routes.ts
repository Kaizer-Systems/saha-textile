import { createHash } from 'node:crypto';

import { SetMetadata } from '@nestjs/common';

/**
 * The routes that change servers, DNS, Cloudflare or a secret and can run on the console's server (round 7 December
 * brief, part A, and owner msg 64, "Cover them all"): product forms on DigitalOcean and Cloudflare screens and Ship's
 * GitHub forms that start, steer or approve a deploy, destroying a droplet, origin pulls, the SSH list, Save layout, a
 * data move's start, undo and old-copy removal, a restart on a server and its approval, and Live deploy's start (a
 * rollback, an older version) and approval. On the server each is confirmed in two steps (CloudConfirm); on the Mac
 * nothing changes (Q1 A). The move watch's automatic undo and Stop are not pressed changes, so they are not here. The
 * changes that need the Mac helper (writing a secret, Rotate, Create Droplet, Finish setup, Renew token) are refused up
 * front on the server, before any vendor write, and marked On the Mac only.
 */
export type CloudRouteKind =
	| 'product'
	| 'destroy'
	| 'origin-pulls'
	| 'ssh'
	| 'move'
	| 'undo'
	| 'remove-old'
	| 'restart'
	| 'restart-review'
	| 'deploy-review'
	| 'deploy'
	| 'layout-save'
	| 'traffic'
	| 'traffic-review'
	| 'rotation'
	| 'rotation-review'
	| 'scale'
	| 'scale-review';

export interface CloudRoute {
	kind: CloudRouteKind;
	/** The path's own parts, decoded: project, repository, then the route's own (screen and form, slot, environment). */
	params: string[];
}

const SEG = '([^/]+)';
const ROUTES: readonly { kind: CloudRouteKind; method: string; re: RegExp }[] = [
	{
		kind: 'product',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/products/${SEG}/form/${SEG}$`),
	},
	{
		kind: 'destroy',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/cloud/${SEG}/droplet-jobs/destroy$`),
	},
	{
		kind: 'origin-pulls',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/cloud/${SEG}/droplet-jobs/reachable/${SEG}/fix$`),
	},
	{ kind: 'ssh', method: 'PUT', re: new RegExp(`^/api/projects/${SEG}/ssh-emails$`) },
	// Run › Layout's data moves (owner, 7 Dec: they change servers); Stop and put back is a brake, left out.
	{ kind: 'move', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/layout/${SEG}/move$`) },
	{ kind: 'undo', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/layout/${SEG}/undo$`) },
	{
		kind: 'remove-old',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/layout/${SEG}/remove-old$`),
	},
	// A restart on a server and its approval, and approving a deploy (owner, 7 Dec msg 62: they change servers too).
	{ kind: 'restart', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/server-restart/${SEG}$`) },
	{
		kind: 'restart-review',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/server-restart/${SEG}/review$`),
	},
	// A Live deploy start (a rollback, an older version) and Save layout (owner, msg 64: "Cover them all").
	{ kind: 'deploy', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/server-deploy/${SEG}$`) },
	{ kind: 'layout-save', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/layout/${SEG}/save$`) },
	{
		kind: 'deploy-review',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/server-deploy/${SEG}/review$`),
	},
	// Run › Load balancing (droplet brief Part 6): a copy out of traffic or back, a server out of the rotation or back,
	// and a scale from the Copies panel, each started and approved; they change servers and Cloudflare's records.
	{ kind: 'traffic', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/balancing/${SEG}/traffic$`) },
	{
		kind: 'traffic-review',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/balancing/${SEG}/traffic/review$`),
	},
	{
		kind: 'rotation',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/balancing/${SEG}/rotation$`),
	},
	{
		kind: 'rotation-review',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/balancing/${SEG}/rotation/review$`),
	},
	{ kind: 'scale', method: 'POST', re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/scaling/${SEG}/scale$`) },
	{
		kind: 'scale-review',
		method: 'POST',
		re: new RegExp(`^/api/projects/${SEG}/repos/${SEG}/scaling/${SEG}/scale/review$`),
	},
];

/** A path part as the browser encoded it; one that does not decode is refused as no route at all. */
function decoded(part: string): string | null {
	try {
		return decodeURIComponent(part);
	} catch {
		return null;
	}
}

/** Which cloud change a request is, by its method and path (no query), or null. */
export function matchRoute(method: string, path: string): CloudRoute | null {
	for (const r of ROUTES) {
		const m = method === r.method ? r.re.exec(path) : null;
		if (!m) continue;
		const params = m.slice(1).map(decoded);
		return params.every((p): p is string => p !== null) ? { kind: r.kind, params } : null;
	}
	return null;
}

/** The parts of a body that are not the change itself: the device check, and a name typed to confirm. */
const LEFT_OUT = new Set(['pin', 'confirm']);

/** One canonical text of a JSON value: object keys sorted, so the same request reads the same whatever its order. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	if (value && typeof value === 'object')
		return `{${Object.keys(value)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
			.join(',')}}`;
	return JSON.stringify(value) ?? 'null';
}

/** The fingerprint of a change's body, without its PIN and typed name: a token is good for this body alone. */
export function bodyHash(body: unknown): string {
	const own =
		body && typeof body === 'object' && !Array.isArray(body)
			? Object.fromEntries(Object.entries(body).filter(([k]) => !LEFT_OUT.has(k)))
			: body;
	return createHash('sha256').update(canonical(own)).digest('hex');
}

export const CLOUD_CHANGE = 'console:cloud-change';
/**
 * Marks a route that changes the cloud: on the console's server it runs only with a confirm token given 5 seconds
 * earlier for this exact request (CloudChangeInterceptor), and once done it is pushed to every other device.
 */
export const CloudChange = (): MethodDecorator => SetMetadata(CLOUD_CHANGE, true);
