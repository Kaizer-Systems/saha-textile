#!/usr/bin/env node
/**
 * Builds an image only while Docker has memory to spare: `node scripts/docker-room.mjs docker build …`.
 *
 * Docker on a Mac is one Linux machine with a fixed amount of memory. When a build takes the last of it, Linux ends
 * whichever program it picks, and that can be a database running beside the build. So the build starts only with
 * BUILD_NEEDS_MB free, and is ended when less than LEAST_LEFT_MB is left while it runs. Exit code 75 means it was not
 * started, or was ended, for want of memory: start it again once there is room.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * Free at the start, in MB. Reasoned, never measured: the three apps at once needed about 9 GB, and the Dockerfile builds
 * one after another now, so the largest alone should stay under 6 GB. The rest is for what runs beside it.
 */
export const BUILD_NEEDS_MB = 8_000;
/**
 * Free while it runs, in MB. Reasoned, never measured: an app's build can take a gigabyte within a few seconds, and ending
 * it takes a moment.
 */
export const LEAST_LEFT_MB = 3_000;
export const NO_ROOM = 75;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The image the builds start from, so nothing else is fetched to look at Docker's memory. */
export const nodeImage = (/** @type {string} */ dockerfile) => /^ARG NODE_IMAGE=(\S+)$/m.exec(dockerfile)?.[1] ?? '';

/** The command that prints Docker's free memory in MB, once a second, for as long as it runs. */
export const lookCommand = (/** @type {string} */ image) => [
	'docker',
	'run',
	'--rm',
	'--init',
	'--entrypoint',
	'sh',
	image,
	'-c',
	"while :; do awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo; sleep 1; done",
];

const ended = (/** @type {import('node:child_process').ChildProcess} */ child) =>
	new Promise((done) => {
		child.once('error', () => done(1));
		child.once('close', (code) => done(code ?? 1));
	});

/**
 * Runs the command while there is room, and answers its exit code, or NO_ROOM.
 * @param {{ look: string[], command: string[], needs?: number, least?: number, say?: (words: string) => void }} what
 * @returns {Promise<number>}
 */
export async function withRoom({
	look,
	command,
	needs = BUILD_NEEDS_MB,
	least = LEAST_LEFT_MB,
	say = (words) => console.error(words),
}) {
	const looker = spawn(look[0] ?? '', look.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] });
	const lookerEnded = ended(looker);
	const lines = createInterface({ input: looker.stdout });
	const first = await Promise.race([new Promise((seen) => lines.once('line', seen)), lookerEnded.then(() => null)]);
	if (first === null) {
		say("Docker's free memory can't be read, so nothing is built. Is Docker running?");
		return 1;
	}
	if (Number(first) < needs) {
		looker.kill();
		await lookerEnded;
		say(
			`Docker has ${first} MB free and the build needs ${needs} MB, so it isn't started: it could end a database that runs beside it. Stop containers you don't need, then start it again.`,
		);
		return NO_ROOM;
	}
	const build = spawn(command[0] ?? '', command.slice(1), { stdio: 'inherit' });
	let short = '';
	const end = (/** @type {string} */ why) => {
		short ||= why;
		build.kill();
	};
	lines.on('line', (free) => {
		if (Number(free) < least) end(`Docker had only ${free} MB left`);
	});
	// The look can be the first thing Linux ends when memory is out, so a build nobody watches any more ends too.
	void lookerEnded.then(() => end("Docker's memory could no longer be read"));
	const stop = () => build.kill();
	process.once('SIGTERM', stop);
	const code = await ended(build);
	process.off('SIGTERM', stop);
	const why = short;
	looker.kill();
	await lookerEnded;
	if (!why) return code;
	say(`The build was ended: ${why}. Stop containers you don't need, then start it again.`);
	return NO_ROOM;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const command = process.argv.slice(2);
	if (command.length === 0) {
		console.error('usage: node scripts/docker-room.mjs docker build …');
		process.exit(2);
	}
	const image = nodeImage(readFileSync(join(ROOT, 'docker/images/Dockerfile'), 'utf8'));
	process.exit(await withRoom({ look: lookCommand(image), command }));
}
