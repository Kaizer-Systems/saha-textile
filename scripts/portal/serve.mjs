/**
 * The developer portal's server image on this Mac (Servers Anywhere brief B: the portal runs on a server or on the
 * Mac, at will). `pnpm portal:persistent` rebuilds as files change; this runs the release image exactly as a server
 * runs it, from the same Compose part (docker/developer-portal/compose.yaml). Both have the same sign-in, and the
 * portal's own program runs beside the image too, on ~/Library/Application Support/Portal Answers: stop
 * `pnpm portal:persistent` and `pnpm portal:answers` first, because its files take one program at a time.
 *
 *   pnpm portal:serve                       the image at http://127.0.0.1:8081, this Mac only (same as `up`), with
 *                                           this Mac's own logins (`pnpm portal:logins`)
 *   pnpm portal:serve -- build              build both images here: saha-textile-developer-portal:local and
 *                                           saha-textile-portal-answers:local
 *   pnpm portal:serve -- up [--tunnel] [--image <ref>] [--answers-image <ref>]
 *                                           --tunnel: docs.sahatextile.com answers from this Mac through the
 *                                           portal's tunnel and Access; no port is published then. The token is
 *                                           docker/developer-portal/env/tunnel-token, read once from Infisical
 *                                           (saha-textile-tools · prod, the folder access.json names) with your own
 *                                           login when it is not there yet. Stop the server's copy first: two
 *                                           connectors share the address. The program's settings, everyone who can
 *                                           sign in among them, are read from /tools into env/answers.env each time,
 *                                           so a changed list is never an old one.
 *   pnpm portal:serve -- down               stop it (the guides volume stays)
 *   pnpm portal:serve -- status
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { replaceFile } from '../secrets/files.mjs';
import { exportFolder } from '../secrets/infisical.mjs';
import { loadInventory, toolsProject } from '../secrets/inventory.mjs';
import { loadAccessConfig } from './access-config.mjs';
import { answersSettings } from './portal-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PART = join(ROOT, 'docker', 'developer-portal');
export const LOCAL_IMAGE = 'saha-textile-developer-portal:local';
export const TOKEN_FILE = join(PART, 'env', 'tunnel-token');
export const LOCAL_ANSWERS_IMAGE = 'saha-textile-portal-answers:local';
export const ANSWERS_ENV_FILE = join(PART, 'env', 'answers.env');
/** The program's address when the Mac runs it itself (`pnpm portal:persistent`, `pnpm portal:answers`). */
const ANSWERS_PORT = 8090;
/** Its data folder on the Mac, the same one. */
export const ANSWERS_DATA = join(homedir(), 'Library', 'Application Support', 'Portal Answers');

const USAGE =
	'Usage: pnpm portal:serve -- [build | up [--tunnel] [--image <ref>] [--answers-image <ref>] | down | status]';

/** The command and its options. */
export function argsOf(argv) {
	const [command = 'up', ...rest] = argv.filter((arg) => arg !== '--');
	if (!['build', 'up', 'down', 'status'].includes(command)) throw new Error(USAGE);
	const index = rest.indexOf('--image');
	const image = index >= 0 ? rest[index + 1] : undefined;
	if (index >= 0 && !image) throw new Error('--image names an image.');
	const at = rest.indexOf('--answers-image');
	const answersImage = at >= 0 ? rest[at + 1] : undefined;
	if (at >= 0 && !answersImage) throw new Error('--answers-image names an image.');
	return { command, tunnel: rest.includes('--tunnel'), image, answersImage };
}

/** The tunnel's token must be a non-empty file readable by this user only (`0400` or `0600`). */
export function tokenProblem(file = TOKEN_FILE, { stat = statSync, read = readFileSync } = {}) {
	let details;
	try {
		details = stat(file);
	} catch {
		return `No tunnel token at ${file}: put the portal tunnel's token there (one line, chmod 400).`;
	}
	if ((details.mode & 0o077) !== 0) return `${file} must be readable by you only (chmod 400).`;
	if (read(file, 'utf8').trim() === '') return `${file} is empty.`;
	return null;
}

/**
 * One Infisical folder of the tools project (saha-textile-tools · prod: the console's and the portal's own values,
 * owner 7 Dec 2026), as names → values: with the owner's login on this Mac, the tools deploy identity in Deploy tools.
 */
export function readFromInfisical(folder, { inventory = loadInventory, exportImpl = exportFolder } = {}) {
	const project = toolsProject(inventory());
	return exportImpl({ projectId: project.projectId, environment: project.environment, folder });
}

/**
 * Writes the tunnel's token from Infisical into `file` (`0400`), with the owner's own CLI login: the folder and name
 * access.json gives (`/tools`, PORTAL_TUNNEL_TOKEN), in the local project, as `pnpm console:tunnel` reads its own.
 * The value is never printed.
 */
export function fetchToken(file, { config = loadAccessConfig(), read = readFromInfisical, write = replaceFile } = {}) {
	const { folder, name } = config.tunnel.token;
	const token = read(folder.slice(1)).get(name)?.trim();
	if (!token) throw new Error(`Infisical ${folder}/${name} is empty: save the portal tunnel's token there first.`);
	write(file, `${token}\n`, 0o400);
}

/**
 * Writes the answers program's settings from Infisical /tools into `file` (`0400`), with the owner's own CLI login,
 * checked as a release checks them (portal-release.mjs answersSettings). No value is printed.
 */
export function fetchAnswersEnv(file, { read = readFromInfisical, write = replaceFile } = {}) {
	write(file, answersSettings(read('tools'), '/tools'), 0o400);
}

/** The source tree's short hash, as the published images are stamped; `local` without git. */
export function buildIdOf(run = spawnSync) {
	const result = run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' });
	return result.status === 0 ? String(result.stdout).trim().slice(0, 12) : 'local';
}

/** The docker commands one request runs, in order (each `[args, env]`). */
export function planOf({ command, tunnel, image, answersImage }, { buildId = 'local' } = {}) {
	const compose = ['compose', '-f', join(PART, 'compose.yaml')];
	const local = [...compose, '-f', join(PART, 'local.compose.yaml')];
	const env = {
		PORTAL_IMAGE: image ?? LOCAL_IMAGE,
		PORTAL_ANSWERS_IMAGE: answersImage ?? LOCAL_ANSWERS_IMAGE,
		PORTAL_ANSWERS_DATA_PATH: ANSWERS_DATA,
	};
	if (command === 'build') {
		return [
			[
				[
					'build',
					'-f',
					join(PART, 'Dockerfile'),
					'--target',
					'portal',
					'--build-arg',
					`BUILD_ID=${buildId}`,
					'-t',
					LOCAL_IMAGE,
					ROOT,
				],
				{},
			],
			[
				[
					'build',
					'-f',
					join(PART, 'answers.Dockerfile'),
					'--target',
					'portal-answers',
					'-t',
					LOCAL_ANSWERS_IMAGE,
					ROOT,
				],
				{},
			],
		];
	}
	if (command === 'down') return [[[...local, 'down'], env]];
	if (command === 'status') return [[[...compose, 'ps'], env]];
	return tunnel
		? [[[...compose, 'up', '--detach', '--wait'], env]]
		: [[[...local, 'up', '--detach', '--wait', 'portal', 'portal-answers'], env]];
}

/** Runs one request; returns the exit code. `run` is spawnSync (inherited terminal). */
export function serve(
	argv,
	{
		run = spawnSync,
		print = console.log,
		tokenCheck = tokenProblem,
		tokenFetch = fetchToken,
		answersFetch = fetchAnswersEnv,
		makeFolder = (folder) => mkdirSync(folder, { recursive: true, mode: 0o700 }),
		exists = existsSync,
	} = {},
) {
	const args = argsOf(argv);
	if (args.command === 'up') {
		let problem;
		try {
			// Two programs on one SQLite file, one of them inside Docker's own machine, could spoil it.
			const busy = run('lsof', ['-nP', `-iTCP:${ANSWERS_PORT}`, '-sTCP:LISTEN'], { stdio: 'ignore' });
			if (busy.status === 0)
				problem =
					'The portal’s program is running on this Mac already: stop pnpm portal:persistent or pnpm portal:answers first.';
			if (!problem && args.tunnel) {
				if (!exists(TOKEN_FILE)) tokenFetch(TOKEN_FILE);
				problem = tokenCheck();
				if (!problem) answersFetch(ANSWERS_ENV_FILE);
			}
			if (!problem) makeFolder(ANSWERS_DATA);
		} catch (error) {
			problem = error.message;
		}
		if (problem) {
			print(problem);
			return 1;
		}
	}
	const wanted = [
		[args.image, LOCAL_IMAGE],
		[args.answersImage, LOCAL_ANSWERS_IMAGE],
	];
	for (const [given, local] of args.command === 'up' ? wanted : []) {
		if (given) continue;
		const found = run('docker', ['image', 'inspect', local], { stdio: 'ignore' });
		if (found.status !== 0) {
			print(`No ${local} on this Mac yet: build it with pnpm portal:serve -- build (or pass the image).`);
			return 1;
		}
	}
	const buildId = args.command === 'build' ? buildIdOf(run) : 'local';
	for (const [dockerArgs, env] of planOf(args, { buildId })) {
		const result = run('docker', dockerArgs, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
		if (result.status !== 0) return result.status ?? 1;
	}
	if (args.command === 'up') {
		print(
			args.tunnel
				? 'The portal answers at https://docs.sahatextile.com from this Mac, through its tunnel and Access.'
				: 'The portal answers at http://127.0.0.1:8081 (this Mac only).',
		);
	}
	return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		process.exitCode = serve(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	}
}
