#!/usr/bin/env node
/**
 * plan-layout: an environment's layout checked, planned and turned into one release folder per server (Servers
 * Anywhere brief A, L1-L3). The pull request's check, deploy-layout.sh and the Release Console all run this same
 * code. Plain Node with no package: the deploy job runs it in a bare checkout.
 *
 *   plan-layout.mjs plan <environment> [--layout <file>] [--previous <file>] [--facts <file>] [--json]
 *       Checks the layout and prints the plan: where each part runs, the deploy order, what changes, the guideline
 *       checks. Exits 1 when it stops (a stop, or a warning not accepted in the layout file).
 *   plan-layout.mjs servers <environment> [--layout <file>]
 *       The layout's server names, one per line.
 *   plan-layout.mjs where <environment> <part> [--layout <file>]
 *       The server the layout puts a part on.
 *   plan-layout.mjs compose <environment> <server> [--layout <file>]
 *       That server's compose file. With no layout file, today's docker/production/compose.yaml, word for word.
 *   plan-layout.mjs firewall <environment> [--layout <file>] [--ranges <file>]
 *       Each server's Cloud Firewall plan; with Cloudflare's ranges (one per line), DigitalOcean's request bodies.
 *   plan-layout.mjs gather <environment> --private <empty folder> [--layout <file>]
 *       (deploy runner) Reads each server's /servers/<name> folder, /internal-tls and /release-console-agent from
 *       Infisical as the deploy identity, and writes the private folder: the values (servers.json, 0600), one SSH
 *       entry per server (ssh/config), and the names-only facts (facts.json).
 *   plan-layout.mjs prepare <environment> --release <folder> --out <empty folder> [--private <folder>]
 *       [--previous <file>] [--images <file>] [--layout <file>]
 *       (deploy runner) Plans with the facts, issues each link's certificate, and writes <out>/<server>/ for every
 *       server, <out>/servers.txt and <out>/waves.txt. Stops, writing nothing, when the plan stops.
 *   plan-layout.mjs move <environment> <part> --phase join|switch --from <server> --to <server> --release <folder>
 *       --out <empty folder> [--private <folder>] [--previous <file>] [--images <file>]
 *       (move-part.sh) The releases for one phase of moving a data part: `join` (the live layout, from --previous,
 *       plus a new copy on --to), `switch` (this commit's layout, the old copy kept on --from). Only the servers
 *       that hold the part or reach it get one.
 *
 * Every message names environments, servers, parts and settings, never an address or a value.
 */
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { indiaDay } from '../india-time.mjs';
import { exportFolder } from '../secrets/infisical.mjs';
import { SecretsError, loadInventory } from '../secrets/inventory.mjs';
import { renderCompose } from './layout/compose.mjs';
import { digitalOceanFirewall, firewallPlan } from './layout/firewall.mjs';
import { loadLayout, validateLayout } from './layout/layout.mjs';
import { PRIVATE_ADDRESS } from './layout/link.mjs';
import { ENVIRONMENTS } from './layout/parts.mjs';
import { buildPlan, describePlan } from './layout/plan.mjs';
import { writeServerRelease } from './layout/split.mjs';
import { LayoutError, parseYaml } from './layout/yaml.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The names a server's /servers/<name> folder holds for the deploy (brief A8). */
export const SERVER_NAMES = ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'PRIVATE_IP', 'DEPLOY_SSH_KEY'];

/**
 * @typedef {{ stdout: (line: string) => void, stderr: (line: string) => void, root?: string,
 *   read?: (environment: string, folder: string) => Map<string, string> | null,
 *   issue?: (authority: string, out: string, names: string[]) => void, today?: string }} Io
 */

/** @param {string[]} args @param {string} name */
function option(args, name) {
	const at = args.indexOf(name);
	if (at < 0) return undefined;
	const value = args[at + 1];
	if (!value || value.startsWith('--')) throw new LayoutError(`${name} needs a value.`);
	return value;
}

/** @param {string} file */
function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		// Never the parser's own words: they quote the file, and servers.json holds values.
		throw new LayoutError(`${file} is not valid JSON.`);
	}
}

/** @param {string} dir */
function emptyFolder(dir) {
	if (existsSync(dir) && readdirSync(dir).length > 0) throw new LayoutError(`${dir} must be empty.`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/**
 * The previous release's layout, from a file given on the command line. It already ran, so it is read as it is: its
 * memory is not fitted again (a later change of the memory table never makes a live layout unreadable).
 * @param {string | undefined} file
 * @param {string} environment
 */
function layoutFile(file, environment) {
	if (!file) return null;
	const { layout, problems } = validateLayout(parseYaml(readFileSync(file, 'utf8')), { environment, fit: false });
	if (!layout) throw new LayoutError(`The layout in ${file} is not valid: ${problems.join(' ')}`);
	return layout;
}

/**
 * The facts: names-only facts from gather, plus each server's status lines (status/<server>.txt, written by
 * deploy-layout.sh from the server's own answer): `running <part>`, `disk-free-gb <n>`, `data-gb <part> <n>`,
 * `unreachable`.
 * @param {string | undefined} folder
 * @returns {import('./layout/checks.mjs').Facts}
 */
export function readFacts(folder) {
	if (!folder) return {};
	/** @type {import('./layout/checks.mjs').Facts} */
	const facts = existsSync(join(folder, 'facts.json')) ? readJson(join(folder, 'facts.json')) : {};
	const statusDir = join(folder, 'status');
	if (!existsSync(statusDir)) return facts;
	facts.servers ??= {};
	facts.running ??= {};
	facts.dataSizeGb ??= {};
	for (const file of readdirSync(statusDir)
		.filter((name) => name.endsWith('.txt'))
		.sort()) {
		const server = file.slice(0, -4);
		const known = (facts.servers[server] ??= {});
		for (const line of readFileSync(join(statusDir, file), 'utf8').split('\n')) {
			const [word, ...rest] = line.trim().split(/\s+/);
			if (word === 'unreachable') known.reachable = false;
			else if (word === 'reachable') known.reachable = true;
			else if (word === 'running' && rest[0]) facts.running[rest[0]] = server;
			else if (word === 'disk-free-gb' && Number.isFinite(Number(rest[0]))) known.diskFreeGb = Number(rest[0]);
			else if (word === 'data-gb' && rest[0] && Number.isFinite(Number(rest[1]))) {
				facts.dataSizeGb[rest[0]] = Number(rest[1]);
			}
		}
	}
	return facts;
}

/**
 * Reads one Infisical folder of an environment's project as the deploy identity; null when it is not there.
 * @param {string} environment
 * @param {string} folder
 * @param {typeof exportFolder} [read]
 */
export function readInfisical(environment, folder, read = exportFolder) {
	const project = loadInventory().projects[environment];
	if (!project) throw new LayoutError(`No Infisical project is set up for ${environment}.`);
	try {
		return read({ projectId: project.projectId, environment: project.environment, folder });
	} catch (error) {
		if (error instanceof SecretsError) return null;
		throw error;
	}
}

/** @param {string} file @param {string} text */
function writePrivate(file, text) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, text, { mode: 0o600 });
	chmodSync(file, 0o600);
}

/**
 * @param {import('./layout/layout.mjs').Layout} layout
 * @param {string} privateDir
 * @param {import('./layout/layout.mjs').Layout | null} previous
 * @param {Io} io
 */
function gather(layout, privateDir, previous, io) {
	const read = io.read ?? readInfisical;
	emptyFolder(privateDir);
	/** @type {Record<string, Record<string, string> | null>} */
	const servers = {};
	/** @type {Record<string, import('./layout/checks.mjs').ServerFacts>} */
	const facts = {};
	const config = [];
	// The previous layout's servers too: one that left is still reached once, to forward or to stop its parts.
	const names = [...new Set([...layout.servers, ...(previous?.servers ?? [])].map((server) => server.name))];
	for (const name of names) {
		const server = { name };
		const values = read(layout.environment, `servers/${server.name}`);
		servers[server.name] = values ? Object.fromEntries(values) : null;
		const address = values?.get('PRIVATE_IP')?.trim() ?? '';
		facts[server.name] = { folder: values !== null, address: PRIVATE_ADDRESS.test(address) };
		const missing = SERVER_NAMES.filter((name) => !(values?.get(name) ?? '').trim());
		if (!values) io.stdout(`${server.name}: no /servers/${server.name} folder.`);
		else if (missing.length > 0) io.stdout(`${server.name}: /servers/${server.name} has no ${missing.join(', ')}.`);
		else io.stdout(`${server.name}: its /servers folder is complete.`);
		if (!values || missing.some((name) => name !== 'PRIVATE_IP')) continue;
		const dir = join(privateDir, 'ssh', server.name);
		writePrivate(join(dir, 'deploy_key'), `${/** @type {string} */ (values.get('DEPLOY_SSH_KEY')).trim()}\n`);
		writePrivate(join(dir, 'known_hosts'), `${/** @type {string} */ (values.get('SSH_KNOWN_HOSTS')).trim()}\n`);
		config.push(
			`Host ${server.name}`,
			`  HostName ${/** @type {string} */ (values.get('SSH_HOST')).trim()}`,
			'  User deploy',
			`  IdentityFile ${join(dir, 'deploy_key')}`,
			'  IdentitiesOnly yes',
			`  UserKnownHostsFile ${join(dir, 'known_hosts')}`,
			'  StrictHostKeyChecking yes',
			'  LogLevel ERROR',
			// The deploy job sets ACCESS_ID and ACCESS_SECRET (the Cloudflare Access service token) in its environment.
			'  ProxyCommand cloudflared access ssh --hostname %h --service-token-id ${ACCESS_ID} --service-token-secret ${ACCESS_SECRET}',
		);
	}
	const tls = names.length > 1 ? read(layout.environment, 'internal-tls') : null;
	if (names.length > 1) {
		const complete = Boolean(tls?.get('CA_CERT')?.trim() && tls.get('CA_KEY')?.trim());
		io.stdout(
			complete ? 'Internal authority: found.' : 'Internal authority: /internal-tls has no CA_CERT and CA_KEY.',
		);
	}
	const agent = read(layout.environment, 'release-console-agent');
	writePrivate(
		join(privateDir, 'servers.json'),
		`${JSON.stringify({ servers, tls: tls ? Object.fromEntries(tls) : null, agent: agent ? Object.fromEntries(agent) : null })}\n`,
	);
	writePrivate(join(privateDir, 'ssh', 'config'), config.length ? `${config.join('\n')}\n` : '');
	writeFileSync(join(privateDir, 'facts.json'), `${JSON.stringify({ servers: facts }, null, '\t')}\n`);
}

/**
 * @param {import('./layout/layout.mjs').Layout} layout
 * @param {string} layoutText
 * @param {{ release: string, out: string, privateDir?: string, previous: import('./layout/layout.mjs').Layout | null,
 *   images?: string, moving?: import('./layout/plan.mjs').Moving | null }} options
 * @param {Io} io
 */
function prepare(layout, layoutText, { release, out, privateDir, previous, images, moving = null }, io) {
	const facts = readFacts(privateDir);
	// A move's own plans: the data part is where the move puts it, whatever runs now.
	if (moving) delete facts.running;
	const plan = buildPlan(layout, { facts, previous: moving ? null : previous, moving });
	for (const line of describePlan(plan, { today: io.today ?? indiaDay() })) io.stdout(line);
	if (plan.verdict === 'stop') return 1;
	emptyFolder(out);
	const several = plan.servers.length > 1;
	// A move's releases go only to the two servers that hold the part, and when its name switches, to those that
	// reach it.
	const shipping = (/** @type {import('./layout/plan.mjs').ServerPlan} */ server) =>
		server.services.length > 0 &&
		(!moving ||
			server.name === moving.from ||
			server.name === moving.to ||
			(moving.phase === 'switch' && server.outbound.some((item) => item.part === moving.part)));
	/** @type {{ servers: Record<string, Record<string, string> | null>, tls: Record<string, string> | null,
	 *   agent: Record<string, string> | null }} */
	const values =
		several && privateDir ? readJson(join(privateDir, 'servers.json')) : { servers: {}, tls: null, agent: null };
	/** @type {Record<string, string>} */
	const addresses = {};
	for (const [name, folder] of Object.entries(values.servers)) {
		if (folder?.PRIVATE_IP) addresses[name] = folder.PRIVATE_IP.trim();
	}
	let authority = '';
	if (several) {
		if (!values.tls?.CA_CERT || !values.tls.CA_KEY) {
			throw new LayoutError(
				'Several servers need the internal authority: /internal-tls has no CA_CERT and CA_KEY.',
			);
		}
		authority = mkdtempSync(join(tmpdir(), 'saha-textile-authority-'));
		writePrivate(join(authority, 'ca.pem'), `${values.tls.CA_CERT.trim()}\n`);
		writePrivate(join(authority, 'ca.key'), `${values.tls.CA_KEY.trim()}\n`);
	}
	const agentImage = images ? /^AGENT_IMAGE=(\S+)$/m.exec(readFileSync(images, 'utf8'))?.[1] : undefined;
	const issue =
		io.issue ??
		((/** @type {string} */ from, /** @type {string} */ to, /** @type {string[]} */ names) => {
			const result = spawnSync(
				'bash',
				[join(io.root ?? ROOT, 'scripts/deploy/internal-tls.sh'), 'issue', from, to, ...names],
				{
					encoding: 'utf8',
				},
			);
			if (result.status !== 0) throw new LayoutError(`The link certificate for ${names[0]} could not be issued.`);
		});
	try {
		for (const server of plan.servers) {
			// A server that left with nothing to forward gets no release: the retire wave stops its parts.
			if (!shipping(server)) continue;
			/** @type {import('./layout/split.mjs').LinkCertificate | undefined} */
			let certificate;
			if (server.link) {
				const dir = mkdtempSync(join(tmpdir(), 'saha-textile-link-'));
				rmSync(dir, { recursive: true });
				issue(authority, dir, server.certificate);
				certificate = {
					ca: readFileSync(join(dir, 'ca.pem'), 'utf8'),
					cert: readFileSync(join(dir, 'link.pem'), 'utf8'),
					key: readFileSync(join(dir, 'link.key'), 'utf8'),
				};
				rmSync(dir, { recursive: true, force: true });
			}
			const { notes } = writeServerRelease({
				release,
				plan,
				server,
				copies: layout.copies,
				layoutText,
				out: join(out, server.name),
				addresses,
				certificate,
				agent: several
					? {
							image: agentImage,
							settings: values.agent ? new Map(Object.entries(values.agent)) : null,
							keys: Object.fromEntries(
								Object.entries(values.servers).map(([name, folder]) => [
									name,
									folder ? new Map(Object.entries(folder)) : null,
								]),
							),
							source: `${layout.environment} (Infisical)`,
						}
					: undefined,
				root: io.root ?? ROOT,
			});
			for (const note of notes) io.stdout(`  ${note}`);
		}
	} finally {
		if (authority) rmSync(authority, { recursive: true, force: true });
	}
	const shipped = plan.servers.filter(shipping);
	writeFileSync(join(out, 'servers.txt'), shipped.map((server) => `${server.name}\n`).join(''));
	writeFileSync(
		join(out, 'waves.txt'),
		plan.waves.flatMap((wave) => wave.servers.map((server) => `${wave.name} ${server}\n`)).join(''),
	);
	writeFileSync(join(out, 'plan.json'), `${JSON.stringify(plan, null, '\t')}\n`);
	io.stdout(`Release folders written for ${shipped.length} server${shipped.length > 1 ? 's' : ''}.`);
	return 0;
}

/**
 * @param {string[]} argv
 * @param {Io} io
 * @returns {number} the exit code
 */
export function main(argv, io) {
	const [command, environment, ...rest] = argv;
	const root = io.root ?? ROOT;
	try {
		if (
			!command ||
			!['plan', 'servers', 'where', 'compose', 'firewall', 'gather', 'prepare', 'move'].includes(command)
		) {
			throw new LayoutError(
				'Usage: plan-layout.mjs plan|servers|where|compose|firewall|gather|prepare|move <environment> …',
			);
		}
		if (!environment || !ENVIRONMENTS.includes(environment)) {
			throw new LayoutError(`Name the environment: ${ENVIRONMENTS.join(', ')}.`);
		}
		const file = option(rest, '--layout');
		// Which servers there are and what runs where is read of a layout that no longer fits as well: a rollback, a restart or a
		// key rotation works on the servers as they run. What would be deployed is always fitted.
		const fit = !['servers', 'where', 'gather'].includes(command);
		const { layout, problems, text } = loadLayout({ root, environment, file: file && resolve(file), fit });
		if (!layout) {
			io.stderr(`FAILED: the layout file is not valid:`);
			for (const problem of problems) io.stderr(`  ${problem}`);
			return 1;
		}
		const previous = layoutFile(option(rest, '--previous'), environment);
		if (command === 'servers') {
			for (const server of layout.servers) io.stdout(server.name);
			return 0;
		}
		if (command === 'where') {
			const server = layout.servers.find((item) => item.parts.includes(rest[0] ?? ''));
			if (!server) throw new LayoutError(`The layout does not place ${rest[0] ?? 'a part'}.`);
			io.stdout(server.name);
			return 0;
		}
		if (command === 'gather') {
			const privateDir = option(rest, '--private');
			if (!privateDir) throw new LayoutError('gather needs --private <empty folder>.');
			gather(layout, resolve(privateDir), previous, io);
			return 0;
		}
		if (command === 'prepare') {
			const release = option(rest, '--release');
			const out = option(rest, '--out');
			if (!release || !out) throw new LayoutError('prepare needs --release <folder> and --out <empty folder>.');
			const privateDir = option(rest, '--private');
			return prepare(layout, text, { release, out, privateDir, previous, images: option(rest, '--images') }, io);
		}
		if (command === 'move') {
			const [part] = rest;
			const phase = option(rest, '--phase');
			const from = option(rest, '--from');
			const to = option(rest, '--to');
			const release = option(rest, '--release');
			const out = option(rest, '--out');
			if (!part || (phase !== 'join' && phase !== 'switch') || !from || !to || !release || !out) {
				throw new LayoutError(
					'move needs <part> --phase join|switch --from <server> --to <server> --release <folder> --out <empty folder>.',
				);
			}
			// Joining follows the live layout (the previous one); switching follows the new one. The server the
			// part goes to (when joining) or comes from (when switching) may not be in that layout: it joins it empty.
			const committed = /** @type {import('./layout/layout.mjs').Layout} */ (
				loadLayout({ root, environment }).layout
			);
			const live = previous ?? committed;
			const base = phase === 'join' ? live : layout;
			const other = phase === 'join' ? to : from;
			const holder = [layout, live, committed]
				.flatMap((item) => item.servers)
				.find((server) => server.name === other);
			if (!holder) throw new LayoutError(`${other} is in neither the live layout nor this one.`);
			const servers = base.servers.some((server) => server.name === other)
				? base.servers
				: [...base.servers, { ...holder, parts: [] }];
			return prepare(
				{ ...base, servers },
				text,
				{
					release,
					out,
					privateDir: option(rest, '--private'),
					previous: null,
					images: option(rest, '--images'),
					moving: { part, from, to, phase },
				},
				io,
			);
		}
		const facts = command === 'plan' ? readFacts(option(rest, '--facts')) : {};
		const plan = buildPlan(layout, { facts, previous });
		if (command === 'compose') {
			const server = plan.servers.find((item) => item.name === rest[0]);
			if (!server)
				throw new LayoutError(
					`Name one of the layout's servers: ${plan.servers.map((item) => item.name).join(', ')}.`,
				);
			io.stdout(renderCompose(server, { copies: layout.copies, root }).replace(/\n$/, ''));
			return 0;
		}
		if (command === 'firewall') {
			const ranges = option(rest, '--ranges');
			const plans = plan.servers.map((server) => firewallPlan(server, environment));
			const out = ranges
				? plans.map((item) => digitalOceanFirewall(item, readFileSync(ranges, 'utf8').split('\n')))
				: plans;
			io.stdout(JSON.stringify(out, null, '\t'));
			return 0;
		}
		if (rest.includes('--json')) {
			io.stdout(JSON.stringify(plan, null, '\t'));
		} else {
			for (const line of describePlan(plan, { today: io.today ?? indiaDay() })) {
				io.stdout(line);
			}
		}
		return plan.verdict === 'go' ? 0 : 1;
	} catch (error) {
		if (!(error instanceof LayoutError)) throw error;
		io.stderr(`FAILED: ${error.message}`);
		return 2;
	}
}

// Run as a command (the real path: a temporary folder on macOS sits behind a symbolic link).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2), {
		stdout: (line) => console.log(line),
		stderr: (line) => console.error(line),
	});
}
