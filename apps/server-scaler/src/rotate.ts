import { pathToFileURL } from 'node:url';

import { watchPartSchema, watchServerSchema, type WATCH_PARTS } from '@saha-textile/release-console-contracts/scaler';
import { z } from 'zod';

/**
 * Takes a server's address out of Cloudflare's A records for the public names it serves, or puts it back (droplet
 * brief R3-E d): the watchers' change, run by the host helper's receive-release word `rotation` as a one-off container
 * of this image with the DNS-only key in its settings file. The decider never runs it and never holds the key.
 *
 *   node dist/rotate.js <server> out|in <public address> <part>…      parts: shop, api, admin
 *
 * The same rules as the Rotation workflow (scripts/deploy/rotate-server.mjs): out removes the address from each name,
 * never the last address of a name (then nothing changes at all), and refuses a server that holds none of them (a
 * person took it out, and it stays out until a person puts it back); in adds it back, proxied as the name's others are.
 * It prints names and counts only, never the address or the key; a refusal prints `FAILED: …` and exits 1.
 */
export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

const HOST_SETTING: Readonly<Record<(typeof WATCH_PARTS)[number], 'STOREFRONT_HOST' | 'API_HOST' | 'ADMIN_HOST'>> = {
	shop: 'STOREFRONT_HOST',
	api: 'API_HOST',
	admin: 'ADMIN_HOST',
};

export const rotationSettingsSchema = z.object({
	CLOUDFLARE_DNS_TOKEN: z.string().min(20),
	CLOUDFLARE_ZONE_ID: z.string().regex(/^[0-9a-f]{32}$/),
	STOREFRONT_HOST: z.string().min(3).optional(),
	API_HOST: z.string().min(3).optional(),
	ADMIN_HOST: z.string().min(3).optional(),
});
export type RotationSettings = z.infer<typeof rotationSettingsSchema>;

export const rotationArgsSchema = z.tuple([watchServerSchema, z.enum(['out', 'in']), z.ipv4()], watchPartSchema);

export class RotationRefused extends Error {}

interface ARecord {
	id: string;
	name: string;
	content: string;
	proxied: boolean;
}

/** One call to Cloudflare's API; its `result`, or a refusal naming the step (never the key). */
async function cloudflare(
	request: typeof fetch,
	token: string,
	path: string,
	step: string,
	init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
	const answer = await request(`${CLOUDFLARE_API}${path}`, {
		method: init.method ?? 'GET',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
	});
	const json = (await answer.json().catch(() => ({}))) as { success?: boolean; result?: unknown };
	if (!answer.ok || json.success === false)
		throw new RotationRefused(`Cloudflare refused ${step} (${answer.status}).`);
	return json.result;
}

/** Takes <address> out of, or back into, each of <names>' A records. Answers the lines to print. */
export async function rotate(input: {
	zone: string;
	token: string;
	server: string;
	address: string;
	names: string[];
	direction: 'out' | 'in';
	request: typeof fetch;
}): Promise<string[]> {
	const { zone, token, server, address, names, request } = input;
	const records = (await cloudflare(
		request,
		token,
		`/zones/${zone}/dns_records?type=A&per_page=5000`,
		'the list of A records',
	)) as ARecord[];
	const of = (name: string) => records.filter((record) => record.name === name);
	const lines: string[] = [];
	if (input.direction === 'out') {
		const mine = records.filter((record) => names.includes(record.name) && record.content === address);
		// A server none of whose names hold it was taken out by a person (the Rotation workflow): the watchers leave
		// it, and never record it as theirs to put back.
		if (mine.length === 0)
			throw new RotationRefused(
				`${server} holds none of ${names.join(', ')}: it is out already, so nothing was changed.`,
			);
		// Every name keeps another address, or nothing is changed.
		for (const record of mine) {
			if (of(record.name).every((other) => other.content === address))
				throw new RotationRefused(`${server} holds the last address of ${record.name}: nothing was changed.`);
		}
		for (const record of mine) {
			await cloudflare(request, token, `/zones/${zone}/dns_records/${record.id}`, `removing ${record.name}`, {
				method: 'DELETE',
			});
			const left = of(record.name).filter((other) => other.content !== address).length;
			lines.push(`${record.name}: ${server} taken out; ${left} address${left > 1 ? 'es' : ''} left.`);
		}
		return lines;
	}
	for (const name of names) {
		const now = of(name);
		if (now.some((record) => record.content === address)) {
			lines.push(`${name}: ${server} is in already.`);
			continue;
		}
		await cloudflare(request, token, `/zones/${zone}/dns_records`, `adding ${name}`, {
			method: 'POST',
			body: { type: 'A', name, content: address, proxied: now[0]?.proxied ?? true, ttl: 1 },
		});
		const count = now.length + 1;
		lines.push(`${name}: ${server} put back; ${count} address${count > 1 ? 'es' : ''}.`);
	}
	return lines;
}

/** The program: its arguments and settings checked, then one rotation. Answers the exit code. */
export async function rotateMain(
	argv: readonly string[],
	env: Record<string, string | undefined>,
	io: { request: typeof fetch; stdout: (line: string) => void; stderr: (line: string) => void },
): Promise<number> {
	const args = rotationArgsSchema.safeParse(argv);
	const settings = rotationSettingsSchema.safeParse(env);
	if (!args.success) {
		io.stderr('FAILED: Usage: rotate.js <server> out|in <public address> <part>… (shop, api, admin).');
		return 1;
	}
	if (!settings.success) {
		io.stderr('FAILED: The rotation settings (CLOUDFLARE_DNS_TOKEN, CLOUDFLARE_ZONE_ID) are missing or wrong.');
		return 1;
	}
	const [server, direction, address, ...parts] = args.data;
	const names = [...new Set(parts)].map((part) => settings.data[HOST_SETTING[part]] ?? '').filter(Boolean);
	if (names.length === 0) {
		io.stderr(`FAILED: ${server} serves no public name this server knows, so it is in no rotation.`);
		return 1;
	}
	try {
		const lines = await rotate({
			zone: settings.data.CLOUDFLARE_ZONE_ID,
			token: settings.data.CLOUDFLARE_DNS_TOKEN,
			server,
			address,
			names,
			direction,
			request: io.request,
		});
		for (const line of lines) io.stdout(line);
		return 0;
	} catch (error) {
		io.stderr(`FAILED: ${error instanceof RotationRefused ? error.message : 'Cloudflare could not be reached.'}`);
		return 1;
	}
}

/** Runs as the program (`node dist/rotate.js …`), never on import. */
export function rotateIfMain(
	entry: string | undefined,
	url: string,
	exit: (code: number) => void = process.exit,
): boolean {
	if (!entry || pathToFileURL(entry).href !== url) return false;
	void rotateMain(process.argv.slice(2), process.env, {
		request: fetch,
		stdout: (line) => console.log(line),
		stderr: (line) => console.error(line),
	}).then(exit);
	return true;
}

rotateIfMain(process.argv[1], import.meta.url);
