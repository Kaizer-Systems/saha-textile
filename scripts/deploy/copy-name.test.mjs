/**
 * A copy's name in a real container: what the Release Console shows under "Ran on" (`api-2`, `worker-1`). The API's own
 * file asks Docker's name server, which a unit test cannot stand in for, so it runs here as it is, in the images' Node
 * (skipped where Docker is not installed).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const FOLDER = join(ROOT, 'apps/api/src/infra/cluster');
const IMAGE = /^ARG NODE_IMAGE=(\S+)$/m.exec(readFileSync(join(ROOT, 'docker/images/Dockerfile'), 'utf8'))?.[1] ?? '';
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 180_000 });
const dockerHere = docker('version').status === 0;

test(
	'a copy in a container finds its own name, also on a network with no way out',
	{ skip: !dockerHere && 'Docker is not installed', timeout: 300_000 },
	() => {
		const name = `saha-textile-copy-name-${process.pid}`;
		const ask = "import('/check/copy-name.ts').then((m) => m.ownCopyName()).then(console.log)";
		const made = docker('network', 'create', '--internal', name);
		assert.equal(made.status, 0, made.stderr);
		try {
			for (const copy of ['api-2', 'worker-1']) {
				const run = docker(
					...['run', '--rm', '--name', `${name}-${copy}`, '--network', name],
					...['-v', `${FOLDER}:/check:ro`, IMAGE, 'node', '--disable-warning=ExperimentalWarning', '-e', ask],
				);
				assert.equal(run.stdout.trim(), copy, run.stderr);
			}
		} finally {
			docker('network', 'rm', name);
		}
	},
);
