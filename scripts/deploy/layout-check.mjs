#!/usr/bin/env node
/**
 * The layouts' pull-request checks (CI job "Layouts"; `pnpm layout:check -- plans|links`). Plain Node with no
 * package, like plan-layout.mjs, so the job needs no install.
 *
 *   layout-check.mjs plans
 *       Plans every docker/production/layouts/<environment>.yaml as the deploy plans it (plan-layout.mjs plan, the
 *       same code): a file that is not valid, a stop, or a warning not accepted in the file fails here, because the
 *       deploy would stop on it. No layout file passes: every environment then runs on its one server.
 *   layout-check.mjs links [--image <image>]
 *       For every layout with more than one server (the environments' files and the examples), writes each server's
 *       link settings (scripts/deploy/layout/link.mjs) with stand-in private addresses and throwaway certificates from
 *       internal-tls.sh in a temporary folder, and runs `nginx -t` on them in the link's own pinned image
 *       (docker/production/parts/link.yaml, unless --image). Needs Docker. The folder is removed after.
 *
 * Prints environments, servers and pass or fail; the stand-in addresses are documentation ranges of the private
 * network, never a server's real address.
 */
import { spawnSync } from 'node:child_process';
import {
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
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LAYOUTS_DIR, isPublic, loadLayout } from './layout/layout.mjs';
import { renderLinkConf } from './layout/link.mjs';
import { PARTS, PLACEABLE } from './layout/parts.mjs';
import { buildPlan } from './layout/plan.mjs';
import { LayoutError, parseYaml } from './layout/yaml.mjs';
import { ROOT, main as planLayout } from './plan-layout.mjs';

/** The examples (the brief's scenarios): their links are checked too, so the link's settings are always tried. */
export const EXAMPLES_DIR = `${LAYOUTS_DIR}/examples`;

/**
 * @typedef {{ stdout: (line: string) => void, stderr: (line: string) => void, root?: string }} Io
 * @typedef {(command: string, args: string[]) => { status: number | null, stdout: string, stderr: string }} Run
 */

/** @type {Run} */
export const runCommand = (command, args) => {
	const result = spawnSync(command, args, { encoding: 'utf8' });
	return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

/**
 * The environments' layout files, by environment (the file's name).
 * @param {string} root
 */
export function layoutFiles(root) {
	const dir = join(root, LAYOUTS_DIR);
	return readdirSync(dir)
		.filter((name) => name.endsWith('.yaml'))
		.sort()
		.map((name) => ({ environment: basename(name, '.yaml'), file: join(dir, name) }));
}

/**
 * Plans every layout file; 0 when every plan would let the deploy go.
 * @param {Io} io
 */
export function checkPlans(io) {
	const root = io.root ?? ROOT;
	const files = layoutFiles(root);
	if (files.length === 0) {
		io.stdout('No layout files: every environment runs on its one server.');
		return 0;
	}
	let failed = 0;
	for (const { environment } of files) {
		io.stdout(`== ${environment}`);
		if (planLayout(['plan', environment], { ...io, root }) !== 0) failed += 1;
	}
	io.stdout(
		failed === 0 ? 'Every layout plans.' : `${failed} layout file${failed > 1 ? 's' : ''} would stop the deploy.`,
	);
	return failed === 0 ? 0 : 1;
}

/**
 * The link's pinned image, read from its part file.
 * @param {string} root
 */
export function linkImage(root) {
	const image = /^\s+image: (\S+)$/m.exec(readFileSync(join(root, 'docker/production/parts/link.yaml'), 'utf8'))?.[1];
	if (!image) throw new LayoutError('docker/production/parts/link.yaml names no image.');
	return image;
}

/**
 * Every layout with more than one server: the environments' files, then the examples.
 * @param {string} root
 */
export function linkedLayouts(root) {
	const examples = join(root, EXAMPLES_DIR);
	const files = [
		...layoutFiles(root).map((item) => ({ name: item.environment, file: item.file })),
		...(existsSync(examples)
			? readdirSync(examples)
					.filter((name) => name.endsWith('.yaml'))
					.sort()
					.map((name) => ({ name: `examples/${basename(name, '.yaml')}`, file: join(examples, name) }))
			: []),
	];
	return files.flatMap(({ name, file }) => {
		const raw = /** @type {{ environment?: unknown }} */ (parseYaml(readFileSync(file, 'utf8')));
		const { layout, problems } = loadLayout({ root, environment: String(raw?.environment), file });
		if (!layout) throw new LayoutError(`${name} is not a valid layout: ${problems.join(' ')}`);
		return layout.servers.length > 1 ? [{ name, layout }] : [];
	});
}

/**
 * Writes every linked server's settings and runs nginx -t on each; 0 when all pass.
 * @param {Io & { image?: string, run?: Run }} io
 */
export function checkLinks(io) {
	const root = io.root ?? ROOT;
	const run = io.run ?? runCommand;
	const image = io.image ?? linkImage(root);
	const layouts = linkedLayouts(root);
	const work = mkdtempSync(join(tmpdir(), 'saha-textile-link-check-'));
	let checked = 0;
	let failed = 0;
	try {
		/** @type {Map<string, string>} */
		const authorities = new Map();
		const tls = (/** @type {string[]} */ args) => {
			const result = run('bash', [join(root, 'scripts/deploy/internal-tls.sh'), ...args]);
			if (result.status !== 0)
				throw new LayoutError(`internal-tls.sh ${args[0]} failed: ${result.stderr.trim()}`);
		};
		for (const { name, layout } of layouts) {
			let authority = authorities.get(layout.environment);
			if (!authority) {
				authority = join(work, `authority-${layout.environment}`);
				tls(['ca', authority, layout.environment]);
				authorities.set(layout.environment, authority);
			}
			const plan = buildPlan(layout);
			// Stand-ins for each server's PRIVATE_IP: the settings need an address, never a real one here.
			const addresses = Object.fromEntries(plan.servers.map((server, at) => [server.name, `10.0.0.${11 + at}`]));
			for (const server of plan.servers.filter((item) => item.link)) {
				const dir = join(work, name.replace('/', '-'), server.name);
				mkdirSync(dir, { recursive: true });
				tls(['issue', authority, join(dir, 'certs'), ...server.certificate]);
				writeFileSync(
					join(dir, 'nginx.conf'),
					renderLinkConf(server, { environment: layout.environment, addresses }),
				);
				// The lists of copies the link includes for its public parts, as bin/lib.sh writes them at first.
				mkdirSync(join(dir, 'upstreams'), { recursive: true });
				for (const part of PLACEABLE.filter(isPublic)) {
					const service = PARTS[part].services[0];
					writeFileSync(
						join(dir, 'upstreams', `${service}.conf`),
						`server ${service}:${PARTS[part].port} resolve max_fails=3 fail_timeout=10s;\n`,
					);
				}
				const result = run('docker', [
					'run',
					'--rm',
					'--network',
					'none',
					'--volume',
					`${dir}:/etc/nginx/link:ro`,
					image,
					'nginx',
					'-t',
					'-c',
					'/etc/nginx/link/nginx.conf',
				]);
				checked += 1;
				if (result.status === 0) io.stdout(`✓ ${name} · ${server.name}: nginx -t passes`);
				else {
					failed += 1;
					io.stderr(`✗ ${name} · ${server.name}: nginx -t fails`);
					for (const line of `${result.stdout}${result.stderr}`.trim().split('\n')) io.stderr(`    ${line}`);
				}
			}
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	io.stdout(
		failed === 0
			? `The links' settings pass nginx -t in ${image} (${checked} servers; a layout with links has two or more).`
			: `${failed} of ${checked} links' settings fail nginx -t in ${image}.`,
	);
	return failed === 0 ? 0 : 1;
}

/**
 * @param {string[]} argv
 * @param {Io & { run?: Run }} io
 * @returns {number} the exit code
 */
export function main(argv, io) {
	try {
		const [command] = argv;
		if (command === 'plans') return checkPlans(io);
		if (command === 'links') {
			const at = argv.indexOf('--image');
			const image = at >= 0 ? argv[at + 1] : undefined;
			if (at >= 0 && (!image || image.startsWith('--'))) throw new LayoutError('--image needs a value.');
			return checkLinks({ ...io, image });
		}
		throw new LayoutError('Usage: layout-check.mjs plans | links [--image <image>]');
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
