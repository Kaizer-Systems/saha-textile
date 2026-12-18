import { join } from 'node:path';

import { z } from 'zod';

/** An optional secret: blank counts as unset. */
const optionalSecret = z.preprocess((value) => (value === '' ? undefined : value), z.string().min(16).optional());

/**
 * The scaler's settings (its container's environment and /run/secrets/scaler.env): where the host's files are mounted,
 * the port the edge sends its upstream lines to, and the read-only operations address with its token. Checked once at
 * start; a bad value stops it with the reason.
 */
export const settingsSchema = z.object({
	/** The host's /proc, read only. */
	HOST_PROC: z.string().min(1).default('/host/proc'),
	/** The host's cgroup tree, read only. */
	HOST_CGROUP: z.string().min(1).default('/host/sys/fs/cgroup'),
	/** /opt/saha-textile/scaler: host/ read only; requests/ and out/ the scaler's own. */
	SCALER_DIR: z.string().min(1).default('/scaler'),
	/** /opt/saha-textile/status, read only (scale.json, traffic.json). */
	STATUS_DIR: z.string().min(1).default('/host/status'),
	/** The UDP port the edge sends its upstream lines to (syslog). */
	SYSLOG_PORT: z.coerce.number().int().min(1).max(65_535).default(5514),
	/** The API's operations address, over the private network: queue counts, sale events, the watchers' votes. */
	OPS_URL: z.url().default('http://api:4000'),
	/** Its bearer key (/api OPS_TOKEN); unset: queue counts and sale events are not read, and the watcher stays idle. */
	OPS_TOKEN: optionalSecret,
	/** The edge's own counters (stub_status), on the private network. */
	EDGE_STATUS_URL: z.url().default('http://edge:8090/edge-status'),
});
export type Settings = z.infer<typeof settingsSchema>;

export const readSettings = (env: Record<string, string | undefined>): Settings => settingsSchema.parse(env);

/** Where each file is, from the settings. */
export interface Paths {
	copies: string;
	rules: string;
	/** host/self.json: this server's name, addresses and public parts (the watcher's). */
	self: string;
	results: string;
	requests: string;
	out: string;
	traffic: string;
	scale: string;
}

export const pathsOf = (settings: Pick<Settings, 'SCALER_DIR' | 'STATUS_DIR'>): Paths => ({
	copies: join(settings.SCALER_DIR, 'host', 'copies.json'),
	rules: join(settings.SCALER_DIR, 'host', 'layout.json'),
	self: join(settings.SCALER_DIR, 'host', 'self.json'),
	results: join(settings.SCALER_DIR, 'host', 'results'),
	requests: join(settings.SCALER_DIR, 'requests'),
	out: join(settings.SCALER_DIR, 'out'),
	traffic: join(settings.STATUS_DIR, 'traffic.json'),
	scale: join(settings.STATUS_DIR, 'scale.json'),
});
