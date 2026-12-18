/**
 * Each server's compose file, put together from docker/production/parts/ (Servers Anywhere brief A, L1). The parts
 * are today's compose.yaml cut into pieces, word for word, so the one-server layout puts back exactly today's file
 * (a test compares them). With more than one server the plan's changes are made to those pieces: services that run
 * elsewhere leave depends_on, data services answer to their internal names, the link is added, and a server with
 * no edge gives the tools container no certificate.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EDGE_HEALTH_PORT } from './firewall.mjs';
import { INBOUND_OFFSET, copiesOf, partOfService } from './parts.mjs';
import { LayoutError } from './yaml.mjs';

/** The part files, from the repository's root. */
export const PARTS_DIR = 'docker/production/parts';

/** The order the part files are put together in: today's compose.yaml order, then the layout's own pieces. */
export const FILE_ORDER = [
	'base',
	'app',
	'mongo',
	'redis',
	'sentinel',
	'search',
	'api',
	'worker',
	'shop',
	'admin',
	'portal',
	'console',
	'edge',
	'scaler',
	'link',
	'ops',
];

/** The private network's own range when release.env sets none (parts/base.yaml's default; a test keeps them in step). */
export const DEFAULT_PRIVATE_SUBNET = '172.30.0.0/24';
export const DEFAULT_PRIVATE_GATEWAY = '172.30.0.1';

/**
 * The last usable address of a private IPv4 network (172.30.0.0/24 → 172.30.0.254): the server's scaler's fixed
 * address, where the edge sends its per-request lines (scaler design §2). Docker hands addresses out from the low end.
 * @param {string} subnet  a.b.c.d/n, with n from 8 to 29
 */
export function lastAddress(subnet) {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(subnet);
	const parts = match ? match.slice(1, 5).map(Number) : [];
	const prefix = match ? Number(match[5]) : 0;
	if (!match || parts.some((part) => part > 255) || prefix < 8 || prefix > 29) {
		throw new LayoutError(
			`PRIVATE_SUBNET must be an IPv4 network from /8 to /29, such as ${DEFAULT_PRIVATE_SUBNET}.`,
		);
	}
	const base = parts.reduce((sum, part) => sum * 256 + part, 0);
	const size = 2 ** (32 - prefix);
	const last = base - (base % size) + size - 2;
	return [24, 16, 8, 0].map((shift) => Math.floor(last / 2 ** shift) % 256).join('.');
}

/** The top-level sections a compose file is written in, after the header and the x- settings. */
const SECTIONS = ['services', 'secrets', 'networks', 'volumes'];

/**
 * @typedef {{ key: string, line: string, body: string[] }} Section
 * @typedef {{ preamble: string[], sections: Section[] }} Part
 */

/** Drops blank lines at the end. @param {string[]} lines */
function trimEnd(lines) {
	const out = [...lines];
	while (out.length > 0 && out.at(-1) === '') out.pop();
	return out;
}

/**
 * Splits a part file into its header (the lines before the first section) and its sections. Lines that start with
 * `#:` are notes about the part file itself and are left out.
 * @param {string} text
 * @returns {Part}
 */
export function readPart(text) {
	/** @type {string[]} */
	const preamble = [];
	/** @type {Section[]} */
	const sections = [];
	for (const line of text.split('\n')) {
		if (line.startsWith('#:')) continue;
		const key = /^([A-Za-z0-9_.-]+):/.exec(line)?.[1];
		if (key) sections.push({ key, line, body: [] });
		else if (sections.length > 0) sections[sections.length - 1].body.push(line);
		else preamble.push(line);
	}
	return {
		preamble: trimEnd(preamble),
		sections: sections.map((section) => ({ ...section, body: trimEnd(section.body) })),
	};
}

/** Cuts a section's body into its entries, one per blank-line-separated block. @param {string[]} body */
function blocks(body) {
	/** @type {string[][]} */
	const out = [[]];
	for (const line of body) {
		if (line === '') out.push([]);
		else out[out.length - 1].push(line);
	}
	return out.filter((block) => block.length > 0);
}

/** The service a block defines. @param {string[]} block */
export function serviceOf(block) {
	const name = block.map((line) => /^ {2}([a-z][a-z0-9_-]*):$/.exec(line)?.[1]).find(Boolean);
	if (!name) throw new LayoutError('A part file holds a block that names no service.');
	return name;
}

/**
 * Leaves out of depends_on every service this server does not run (whole key when none is left).
 * @param {string[]} block
 * @param {Set<string>} present
 */
export function keepDependsOn(block, present) {
	const at = block.findIndex((line) => /^ {4}depends_on:/.test(line));
	if (at < 0) return block;
	const flow = /^ {4}depends_on: \[(.*)\]$/.exec(block[at]);
	if (flow) {
		const names = flow[1].split(',').map((name) => name.trim());
		const kept = names.filter((name) => present.has(name));
		if (kept.length === names.length) return block;
		return [
			...block.slice(0, at),
			...(kept.length ? [`    depends_on: [${kept.join(', ')}]`] : []),
			...block.slice(at + 1),
		];
	}
	/** @type {string[]} */
	const kept = [];
	let end = at + 1;
	while (end < block.length && /^ {6}/.test(block[end])) {
		const name = /^ {6}([a-z][a-z0-9_-]*):/.exec(block[end])?.[1] ?? '';
		const entry = [block[end]];
		end += 1;
		while (end < block.length && /^ {8}/.test(block[end])) entry.push(block[end++]);
		if (present.has(name)) kept.push(...entry);
	}
	if (kept.length === end - at - 1) return block;
	return [...block.slice(0, at), ...(kept.length ? [block[at], ...kept] : []), ...block.slice(end)];
}

/** Sets a service's number of copies (its `scale:` line). @param {string[]} block @param {number} copies */
export function setCopies(block, copies) {
	return block.map((line) => (/^ {4}scale: \d+$/.test(line) ? `    scale: ${copies}` : line));
}

/** Gives a service names on the private network. @param {string[]} block @param {string[]} names */
export function addAliases(block, names) {
	const at = block.indexOf('    networks: [private]');
	if (at < 0) throw new LayoutError(`${serviceOf(block)} has no "networks: [private]" line to give names to.`);
	return [
		...block.slice(0, at),
		'    networks:',
		'      private:',
		'        aliases:',
		...names.map((name) => `          - ${name}`),
		...block.slice(at + 1),
	];
}

/** Leaves a service's volumes out (the tools container on a server with no edge has no certificate). */
export function dropVolumes(/** @type {string[]} */ block) {
	const at = block.indexOf('    volumes:');
	if (at < 0) return block;
	let end = at + 1;
	while (end < block.length && /^ {6}- /.test(block[end])) end += 1;
	return [...block.slice(0, at), ...block.slice(end)];
}

/**
 * The link's two marker lines, filled: the names it answers to (none: plain `networks: [private]`) and the ports
 * it publishes on this server's private address (none: no `ports`).
 * @param {string[]} block
 * @param {import('./plan.mjs').ServerPlan} server
 */
export function fillLink(block, server) {
	const names = [...new Set(server.outbound.flatMap((out) => out.names))];
	const ports = server.inbound.map((item) => item.port);
	/** @type {string[]} */
	const out = [];
	for (let i = 0; i < block.length; i += 1) {
		const line = block[i];
		if (line === "          - '@@ALIASES@@'") {
			if (names.length > 0) out.push(...names.map((name) => `          - ${name}`));
			else out.splice(out.length - 3, 3, '    networks: [private]');
		} else if (line === "      - '@@PORTS@@'") {
			if (ports.length > 0) {
				out.push(
					...ports.map(
						(port) =>
							`      - '\${PRIVATE_IP:?the layout sets PRIVATE_IP}:${port}:${port + INBOUND_OFFSET}'`,
					),
				);
			} else out.pop();
		} else out.push(line);
	}
	return out;
}

/**
 * The edge's private health listener (several servers only), published on the server's private address.
 * @param {string[]} block
 */
export function addHealthPort(block) {
	const at = block.indexOf('    ports:');
	if (at < 0) throw new LayoutError('The edge has no "ports:" to add its health listener to.');
	return [
		...block.slice(0, at + 2),
		`      - '\${PRIVATE_IP:?the layout sets PRIVATE_IP}:${EDGE_HEALTH_PORT}:${EDGE_HEALTH_PORT}'`,
		...block.slice(at + 2),
	];
}

/**
 * A named volume kept on the server's attached DigitalOcean volume instead of Docker's own folder.
 * @param {string[]} entry  `  name:` (one line)
 */
export function bindVolume(entry) {
	const name = /^ {2}([a-z][a-z0-9_]*):$/.exec(entry[0])?.[1];
	if (!name || entry.length !== 1) throw new LayoutError('A volume in a part file is more than its name.');
	return [
		entry[0],
		'    driver: local',
		'    driver_opts:',
		'      type: none',
		'      o: bind',
		`      device: \${DATA_VOLUME_PATH:?the layout sets DATA_VOLUME_PATH}/${name}`,
	];
}

/**
 * One server's compose file. Every part's copies come from the layout (droplet brief R2-C): a service whose part file
 * has a `scale:` line gets the layout's count there. Memory ceilings are not written here: the part files read them
 * from release.env, which split.mjs fills for each server (memory.mjs). `scaler` adds the server's scaler
 * (parts/scaler.yaml), for a release that names its image.
 * @param {import('./plan.mjs').ServerPlan} server
 * @param {{ copies: Record<string, number>, scaler?: boolean, read?: (part: string) => string, root?: string }} options
 */
export function renderCompose(server, { copies, scaler = false, read, root = process.cwd() }) {
	const readFile =
		read ?? ((/** @type {string} */ part) => readFileSync(join(root, PARTS_DIR, `${part}.yaml`), 'utf8'));
	const wanted = new Set([
		'base',
		...(server.parts.includes('api') || server.parts.includes('worker') ? ['app'] : []),
		...server.parts,
		...(server.sentinel ? ['sentinel'] : []),
		...(server.edge ? ['edge'] : []),
		...(scaler ? ['scaler'] : []),
		...(server.link ? ['link'] : []),
		'ops',
	]);
	const present = new Set(server.services);
	/** @type {string[]} */
	let preamble = [];
	/** @type {string[][]} */
	const extensions = [];
	/** @type {Record<string, string[][]>} */
	const bodies = { services: [], secrets: [], networks: [], volumes: [] };
	for (const name of FILE_ORDER) {
		if (!wanted.has(name)) continue;
		const part = readPart(readFile(name));
		if (name === 'base') preamble = part.preamble;
		for (const section of part.sections) {
			if (section.key.startsWith('x-')) {
				extensions.push([section.line, ...section.body]);
			} else if (!SECTIONS.includes(section.key)) {
				throw new LayoutError(
					`parts/${name}.yaml has a ${section.key} section; a part holds ${SECTIONS.join(', ')}.`,
				);
			} else if (section.key === 'services') {
				for (let block of blocks(section.body)) {
					const service = serviceOf(block);
					block = keepDependsOn(block, present);
					const part = partOfService(service);
					if (part) block = setCopies(block, copiesOf(copies, part));
					if (server.aliases[service]) block = addAliases(block, server.aliases[service]);
					if (service === 'ops' && !server.edge) block = dropVolumes(block);
					if (service === 'link') block = fillLink(block, server);
					if (service === 'edge' && server.checkedBy.length > 0) block = addHealthPort(block);
					bodies.services.push(block);
				}
			} else if (section.key === 'volumes' && server.dataVolume) {
				for (const line of section.body) bodies.volumes.push(bindVolume([line]));
			} else {
				bodies[section.key].push(section.body);
			}
		}
	}
	const out = [preamble.join('\n'), ...extensions.map((lines) => lines.join('\n'))];
	for (const key of SECTIONS) {
		if (bodies[key].length === 0) continue;
		const joiner = key === 'services' ? '\n\n' : '\n';
		out.push(`${key}:\n${bodies[key].map((lines) => lines.join('\n')).join(joiner)}`);
	}
	return `${out.join('\n\n')}\n`;
}
