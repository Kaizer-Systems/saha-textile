/**
 * `pnpm console:move` — moves the Release Console's data between its own server and this Mac (Servers Anywhere brief
 * C1, owner msg 39), through each console's API, signed in with your own login ID (or email) and PIN there:
 *
 *   pnpm console:move --from https://console.sahatextile.com --to http://127.0.0.1:4400   both steps at once
 *   pnpm console:move out [--console <url>] [--file <path>]     hand the data over: a copy saved on this Mac
 *   pnpm console:move in --file <path> [--console <url>] [--force]   bring a copy in
 *   pnpm console:move take-back [--console <url>]               call a move off (the console takes the agents again)
 *   pnpm console:move undo [--console <url>]                    put back the data from before the last copy came in
 *   pnpm console:move status [--console <url>]
 *
 * `--console` is this Mac's console (http://127.0.0.1:4400) unless named. An https console sits behind Cloudflare
 * Access: set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (a service token its Access application lets in). The
 * copy holds history, alerts, the agents' pinned public keys, projects, settings, and the accounts' names, login IDs
 * and pictures; never a key value, a PIN, a password or a passkey. It is saved under ~/.release-console/moves (folder 0700, file 0600). Nothing prints a value.
 */
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const LOCAL = `http://127.0.0.1:${Number(process.env.CONSOLE_PORT ?? 4400)}`;

export class MoveError extends Error {}

/** Asks for the email or login ID on the terminal. */
export function askId(base, { input = process.stdin, output = process.stdout } = {}) {
	return new Promise((resolve) => {
		const rl = createInterface({ input, output });
		rl.question(`Email or login ID for the console at ${base}: `, (id) => {
			rl.close();
			resolve(id.trim());
		});
	});
}

/** Asks for the PIN on the terminal, without showing it. */
export function askPin(base, { input = process.stdin, output = process.stdout } = {}) {
	return new Promise((resolve) => {
		const rl = createInterface({ input, output, terminal: true });
		const shown = /** @type {{ _writeToOutput?: (s: string) => void }} */ (rl);
		output.write(`PIN for the console at ${base}: `);
		shown._writeToOutput = () => undefined;
		rl.question('', (pin) => {
			rl.close();
			output.write('\n');
			resolve(pin.trim());
		});
	});
}

/**
 * One console's API: its address, the Access token for an https one, its session once unlocked.
 * @param {string} base
 * @param {{ fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv }} [options]
 */
export function consoleAt(base, { fetchImpl = fetch, env = process.env } = {}) {
	const url = base.replace(/\/+$/, '');
	if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url))
		throw new MoveError(`${base} is not a console address: https, or this Mac (http://127.0.0.1:<port>).`);
	const access =
		url.startsWith('https://') && env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET
			? { 'CF-Access-Client-Id': env.CF_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': env.CF_ACCESS_CLIENT_SECRET }
			: {};
	let session = '';
	/**
	 * @param {string} path
	 * @param {{ method?: string, body?: unknown, bytes?: boolean }} [options]
	 */
	async function call(path, { method = 'GET', body, bytes = false } = {}) {
		let res;
		try {
			res = await fetchImpl(`${url}${path}`, {
				method,
				headers: {
					accept: bytes ? 'application/octet-stream' : 'application/json',
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(session ? { 'x-console-session': session } : {}),
					...access,
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				redirect: 'manual',
				signal: AbortSignal.timeout(30 * 60_000),
			});
		} catch {
			throw new MoveError(`The console at ${url} is not answering.`);
		}
		if (res.status >= 300 && res.status < 400)
			throw new MoveError(
				`Cloudflare Access asked for a sign-in at ${url}: set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.`,
			);
		if (!res.ok) {
			const words = await res.json().catch(() => null);
			const message = words && typeof words.message === 'string' ? `: ${words.message}` : '.';
			throw new MoveError(`The console at ${url} answered ${res.status}${message}`);
		}
		return bytes ? Buffer.from(await res.arrayBuffer()) : res.json();
	}
	return {
		url,
		call,
		/** Whether this console has named accounts: then a sign-in starts with the email or login ID. */
		async asksWho() {
			return (await call('/api/lock/status')).named === true;
		},
		/**
		 * Signs in (the console's session for the next calls): finds the account by its email or login ID, then its PIN.
		 * @param {{ id?: string, pin: string }} who `id` is left out on a console without named accounts yet.
		 */
		async unlock({ id, pin }) {
			const found = id ? await call('/api/lock/find', { method: 'POST', body: { id } }) : null;
			const answer = await call('/api/lock/unlock', {
				method: 'POST',
				body: found ? { account: found.account.id, pin } : { pin },
			});
			if (!answer || typeof answer.session !== 'string')
				throw new MoveError(`The console at ${url} gave no session.`);
			session = answer.session;
		},
	};
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Hands the data over: the console stops taking the agents' frames and makes a copy, fetched here part by part.
 * @param {ReturnType<typeof consoleAt>} from
 * @param {{ id?: string, pin: string }} who
 * @param {{ file?: string, home?: string, say?: (line: string) => void }} [options]
 */
export async function moveOut(from, who, { file, home = homedir(), say = (l) => console.log(l) } = {}) {
	await from.unlock(who);
	const copy = await from.call('/api/console/move/out', { method: 'POST', body: { pin: who.pin } });
	say(
		`${from.url} handed its data over: copy ${copy.id}, ${copy.bytes} bytes in ${copy.parts} part(s). It takes no frames now.`,
	);
	const dir = join(home, '.release-console', 'moves');
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = file ?? join(dir, `${copy.id}.db.gz`);
	const fd = openSync(path, 'w', 0o600);
	const hash = createHash('sha256');
	let bytes = 0;
	try {
		for (let n = 0; n < copy.parts; n++) {
			const part = await from.call(`/api/console/move/out/${copy.id}/${n}`, { bytes: true });
			writeSync(fd, part);
			hash.update(part);
			bytes += part.length;
		}
	} finally {
		closeSync(fd);
	}
	if (bytes !== copy.bytes || hash.digest('hex') !== copy.sha256)
		throw new MoveError(`The copy did not arrive whole (${bytes} of ${copy.bytes} bytes); run it again.`);
	say(`Saved ${path}.`);
	return path;
}

/**
 * Brings a copy in: sent part by part, checked there, then taken over.
 * @param {ReturnType<typeof consoleAt>} to
 * @param {{ id?: string, pin: string }} who
 * @param {string} path
 * @param {{ force?: boolean, say?: (line: string) => void }} [options]
 */
export async function moveIn(to, who, path, { force = false, say = (l) => console.log(l) } = {}) {
	const data = readFileSync(path);
	await to.unlock(who);
	const started = await to.call('/api/console/move/in', {
		method: 'POST',
		body: { pin: who.pin, bytes: data.length, sha256: sha256(data) },
	});
	for (let n = 0; n < started.parts; n++)
		await to.call(`/api/console/move/in/${started.id}/${n}`, {
			method: 'PUT',
			body: { data: data.subarray(n * started.partBytes, (n + 1) * started.partBytes).toString('base64') },
		});
	const done = await to.call(`/api/console/move/in/${started.id}/finish`, {
		method: 'POST',
		body: { pin: who.pin, force },
	});
	const rows = Object.values(done.tables).reduce((a, b) => a + b, 0);
	say(
		`${to.url} brought the copy in (${rows} rows) and takes the agents' frames now. Its own data was saved first: ${done.before}.`,
	);
	return done;
}

/** The next step: where the tunnel's connector must run now. */
export function tunnelHint(to) {
	return to.startsWith('https://')
		? 'Next: run the Deploy tools workflow (action start) so the tunnel connects on the server, and pnpm console:tunnel stop on this Mac.'
		: 'Next: pnpm console:tunnel start (this Mac takes console.sahatextile.com), and stop the server’s with the Deploy tools workflow (action stop).';
}

/** Reads `--name value` flags and bare words. */
export function parseArgs(argv) {
	const flags = {};
	const words = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--force') flags.force = true;
		else if (arg.startsWith('--')) {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith('--')) throw new MoveError(`${arg} needs a value.`);
			flags[arg.slice(2)] = value;
			i++;
		} else words.push(arg);
	}
	return { flags, words };
}

/**
 * @param {string[]} argv
 * @param {{ fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv, home?: string, id?: (base: string) => Promise<string>, pin?: (base: string) => Promise<string>, say?: (line: string) => void }} [deps]
 */
export async function main(argv, deps = {}) {
	const { fetchImpl, env, home, id = askId, pin = askPin, say = (l) => console.log(l) } = deps;
	const { flags, words } = parseArgs(argv);
	const at = (base) => consoleAt(base, { fetchImpl, env });
	const who = async (c) => ({ id: (await c.asksWho()) ? await id(c.url) : undefined, pin: await pin(c.url) });
	const action = words[0] ?? (flags.from || flags.to ? 'move' : 'status');
	const one = at(flags.console ?? LOCAL);
	if (action === 'move') {
		if (!flags.from || !flags.to) throw new MoveError('Name both consoles: --from <url> --to <url>.');
		const from = at(flags.from);
		const to = at(flags.to);
		const path = await moveOut(from, await who(from), { file: flags.file, home, say });
		await moveIn(to, await who(to), path, { force: flags.force === true, say });
		say(tunnelHint(to.url));
		return;
	}
	if (action === 'out') {
		await moveOut(one, await who(one), { file: flags.file, home, say });
		say('Bring it in on the other console: pnpm console:move in --file <that file> --console <its address>.');
		return;
	}
	if (action === 'in') {
		if (!flags.file) throw new MoveError('Name the copy: --file <path>.');
		await moveIn(one, await who(one), flags.file, { force: flags.force === true, say });
		say(tunnelHint(one.url));
		return;
	}
	if (action === 'take-back' || action === 'undo') {
		const me = await who(one);
		await one.unlock(me);
		const answer = await one.call(`/api/console/move/${action}`, { method: 'POST', body: { pin: me.pin } });
		say(
			action === 'take-back'
				? `${one.url} takes the agents' frames again.`
				: `${one.url} put back its data from before the last copy (what it replaced is in ${answer.before}).`,
		);
		return;
	}
	if (action === 'status') {
		const brief = await one.call('/api/console/move/state');
		say(
			`${one.url}: console ${brief.consoleId}, ${brief.state === 'active' ? 'takes the agents’ frames' : `handed its data over (${brief.since})`}.`,
		);
		return;
	}
	throw new MoveError(
		'Use: pnpm console:move --from <url> --to <url> | out | in --file <path> | take-back | undo | status',
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.error(
			error instanceof MoveError ? error.message : `Unexpected failure (${error?.code ?? error?.name}).`,
		);
		process.exitCode = 1;
	}
}
