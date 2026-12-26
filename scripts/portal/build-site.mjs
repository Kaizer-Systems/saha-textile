/**
 * The developer portal's one composite build (Servers Anywhere brief B): Docusaurus with Storybook, TypeDoc, the
 * Scalar API reference and the MongoDB catalogue mounted under it, each child checked, then the build manifest
 * (`portal-build.json`) and the release gate's probe list (`portal-probes.json`), then the portal's own sign-in
 * (sign-in-files.mjs): its page, and the session's script in every page. The same steps run for
 * `pnpm portal:persistent` on the Mac (every rebuild) and for the portal image (docker/developer-portal/Dockerfile),
 * so the hosted portal is exactly what the Mac shows.
 *
 *   node scripts/portal/build-site.mjs --out <folder> [--build-id <id>] [--skip-validation]
 *
 * The finished site is `<folder>/site`; the other folders beside it are the children's own builds.
 *
 * `--skip-validation` leaves out the first step, scripts/validate-developer-portal.mjs (the pages' front matter,
 * sources, links and freshness against the git history), for a local look at a working copy whose pages are not yet
 * marked fresh. A release never uses it.
 */
import { spawn } from 'node:child_process';
import { cp, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { addSignIn } from './sign-in-files.mjs';
import { probesOf } from './site-probes.mjs';

export const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PORTAL = '@saha-textile/developer-portal';
const STORYBOOK = '@saha-textile/developer-portal-storybook';
const TYPEDOC = '@saha-textile/developer-portal-typedoc';
const SCALAR = '@saha-textile/developer-portal-scalar';
const API = '@saha-textile/api';

/** Where each part of one build goes inside its work folder. */
export function layoutOf(work) {
	return {
		site: join(work, 'site'),
		storybook: join(work, 'storybook'),
		typedoc: join(work, 'typedoc'),
		scalar: join(work, 'scalar'),
		catalogue: join(work, 'mongodb-catalogue'),
		openapi: join(work, 'openapi.json'),
	};
}

/**
 * The build's commands in order: what each says while it runs, then the command itself. `validate: false` leaves
 * out the source validation (see above).
 */
export function buildSteps(root, parts, { validate = true } = {}) {
	const node = process.execPath;
	const pnpm = (...args) => ['corepack', ['pnpm', ...args]];
	return [
		...(validate ? [['validating sources', node, ['scripts/validate-developer-portal.mjs']]] : []),
		['composing shared TypeDoc theme', node, ['apps/developer-portal-typedoc/scripts/compose-theme.mjs']],
		[
			'checking Storybook component coverage',
			node,
			['apps/developer-portal-storybook/scripts/check-component-coverage.mjs'],
		],
		[
			'composing isolated application styles for Storybook',
			node,
			['apps/developer-portal-storybook/scripts/compose-application-styles.mjs'],
		],
		[
			'building the Angular Storybook child',
			...pnpm(
				'--filter',
				STORYBOOK,
				'exec',
				'ng',
				'run',
				'developer-portal-storybook:build-storybook',
				'--output-dir',
				parts.storybook,
			),
			{ env: { STORYBOOK_DISABLE_TELEMETRY: '1' } },
		],
		[
			'building the TypeDoc child',
			...pnpm('--filter', TYPEDOC, 'exec', 'typedoc', '--options', 'typedoc.json', '--out', parts.typedoc),
		],
		['building the API for its OpenAPI document', ...pnpm('--filter', API, 'exec', 'nest', 'build')],
		[
			'generating the source-only OpenAPI artifact',
			node,
			['apps/api/dist/generate-openapi.js', '--output', parts.openapi],
		],
		[
			'building the Scalar child with Test Request available',
			...pnpm('--filter', SCALAR, 'exec', 'vite', 'build', '--outDir', parts.scalar),
		],
		[
			'generating the source-only MongoDB catalogue',
			node,
			// The OpenAPI document just written, so "Used by" links land on each operation in the API reference.
			[
				'--import',
				'tsx',
				'scripts/generate-catalogue.ts',
				'--output',
				parts.catalogue,
				'--openapi',
				parts.openapi,
			],
			{ cwd: join(root, 'packages/adapters-db-mongo') },
		],
		['building Docusaurus', ...pnpm('--filter', PORTAL, 'exec', 'docusaurus', 'build', '--out-dir', parts.site)],
	].map(([label, command, args, options = {}]) => ({ label, command, args, options }));
}

/** A child's build must leave a non-empty index page, or the composite is refused. */
export async function verifySurface(label, directory) {
	const indexPath = join(directory, 'index.html');
	let details;
	try {
		details = await stat(indexPath);
	} catch {
		throw new Error(`${label} did not generate ${indexPath}`);
	}
	if (!details.isFile() || details.size === 0) throw new Error(`${label} generated an empty index page`);
}

/** The manifest the portal serves at /portal-build.json (which children are mounted where). */
export function manifestOf({ buildSequence, buildId, builtAt }) {
	return {
		buildSequence,
		buildId,
		builtAt,
		children: {
			docusaurus: '/',
			storybook: '/storybook/',
			typedoc: '/typedoc/',
			scalar: {
				route: '/api/reference/',
				openapi: '/api/openapi.json',
				status: 'scaffolded',
				testRequest: true,
			},
			mongodbCatalogue: {
				route: '/database/catalogue/',
				status: 'scaffolded-current-evidence',
			},
		},
	};
}

/** Runs one command with the terminal attached. */
export function spawnStep(command, args, options = {}, { root = REPOSITORY_ROOT, start = spawn, log = () => {} } = {}) {
	return new Promise((resolvePromise, rejectPromise) => {
		log(`run: ${command} ${args.join(' ')}`);
		const child = start(command, args, {
			cwd: options.cwd ?? root,
			env: { ...process.env, ...options.env },
			stdio: 'inherit',
		});
		child.once('error', rejectPromise);
		child.once('exit', (code, signal) => {
			if (code === 0) {
				resolvePromise();
				return;
			}
			rejectPromise(
				new Error(`${command} ${args.join(' ')} failed with ${signal ? `signal ${signal}` : `exit ${code}`}`),
			);
		});
	});
}

/**
 * Builds the whole portal into `work` and returns the finished site's folder. `run(command, args, options)` runs
 * one step: `spawnStep` from the command line, the persistent server's own runner (which it can stop) on the Mac.
 * `log` hears each step's name.
 */
export async function buildPortalSite({
	work,
	run,
	root = REPOSITORY_ROOT,
	log = () => {},
	buildSequence = 1,
	buildId = 'local',
	validate = true,
	now = () => new Date(),
	signIn = addSignIn,
}) {
	const parts = layoutOf(work);
	if (!validate) log('source validation left out (--skip-validation: never for a release)');
	for (const step of buildSteps(root, parts, { validate })) {
		log(step.label);
		await run(step.command, step.args, step.options);
	}

	await Promise.all([
		verifySurface('Docusaurus', parts.site),
		verifySurface('Storybook', parts.storybook),
		verifySurface('TypeDoc', parts.typedoc),
		verifySurface('Scalar', parts.scalar),
		verifySurface('MongoDB catalogue', parts.catalogue),
	]);

	await Promise.all([
		cp(parts.storybook, join(parts.site, 'storybook'), { recursive: true }),
		cp(parts.typedoc, join(parts.site, 'typedoc'), { recursive: true }),
		cp(parts.scalar, join(parts.site, 'api', 'reference'), { recursive: true }),
		cp(parts.openapi, join(parts.site, 'api', 'openapi.json')),
		cp(parts.catalogue, join(parts.site, 'database', 'catalogue'), { recursive: true }),
	]);

	const manifest = manifestOf({ buildSequence, buildId, builtAt: now().toISOString() });
	await writeFile(join(parts.site, 'portal-build.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
	await writeFile(
		join(parts.site, 'portal-probes.json'),
		`${JSON.stringify(await probesOf(parts.site), null, 2)}\n`,
		'utf8',
	);
	const { pages, without } = await signIn(parts.site, root);
	log(`the sign-in is in place; ${pages} pages lock after 15 minutes without use`);
	if (without.length > 0) log(`without a head, so without the idle lock: ${without.join(', ')}`);
	log('composite verification passed');
	return parts.site;
}

/** `--out <folder>` (required), `--build-id <id>` (default `local`) and `--skip-validation`. */
export function argsOf(argv) {
	const read = (name) => {
		const index = argv.indexOf(name);
		return index >= 0 ? argv[index + 1] : undefined;
	};
	const out = read('--out');
	if (!out) {
		throw new Error(
			'Usage: node scripts/portal/build-site.mjs --out <folder> [--build-id <id>] [--skip-validation]',
		);
	}
	const buildId = read('--build-id') ?? 'local';
	if (!/^[A-Za-z0-9._-]{1,64}$/.test(buildId)) throw new Error('--build-id takes letters, digits, . _ or - only.');
	return { work: resolve(out), buildId, validate: !argv.includes('--skip-validation') };
}

export async function main(argv = process.argv.slice(2), { build = buildPortalSite, print = console.log } = {}) {
	const { work, buildId, validate } = argsOf(argv);
	const site = await build({
		work,
		buildId,
		validate,
		run: spawnStep,
		log: (message) => print(`[portal:build] ${message}`),
	});
	print(`[portal:build] site ready at ${site}`);
	return site;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		process.stderr.write(`[portal:build] ${error.message}\n`);
		process.exitCode = 1;
	});
}
