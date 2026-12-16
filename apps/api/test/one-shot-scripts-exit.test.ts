import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildMongoConfig, connectMongo, disconnectMongo, getMongoose } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * One-shot scripts exit on their own (droplet brief round 3). The scripts CI and deploys run from the build compose the
 * whole application, so anything a cluster helper starts (a job poller, a change stream, a Redis client) would keep the
 * process alive after its work. This builds the API once, runs the built scripts on a test database the way CI's
 * browser job and a deploy do (outside Vitest, so nothing is switched off for tests), and asserts each ends by itself.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/one-shot-scripts-exit.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const API = resolve(__dirname, '..');
const OUT = join(API, 'node_modules', '.cache', `one-shot-exit-${process.pid}`);
const DATABASE = `saha_textile_it_one_shot_${randomUUID().slice(0, 8)}`;

/** Runs a built script; resolves with its exit code, or "hung" when it is still running after `limitMs`. */
function runScript(args: string[], limitMs: number): Promise<{ code: number | null; ms: number }> {
	const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_DB_NAME: DATABASE, REDIS_DB: '15' };
	// Outside Vitest, as in CI and on a server: nothing may be switched off because a test runs it.
	delete env.VITEST;
	delete env.VITEST_POOL_ID;
	delete env.VITEST_WORKER_ID;
	const started = Date.now();
	const child = spawn(process.execPath, args, { cwd: API, env, stdio: 'ignore' });
	return new Promise((done, fail) => {
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			fail(new Error(`${args[0]} did not exit within ${limitMs} ms`));
		}, limitMs);
		child.once('exit', (code) => {
			clearTimeout(timer);
			done({ code, ms: Date.now() - started });
		});
	});
}

describe.skipIf(!hasMongoEnv())('one-shot scripts exit on their own', () => {
	beforeAll(() => {
		const built = spawnSync(
			process.execPath,
			[require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', OUT],
			{ cwd: API, encoding: 'utf8' },
		);
		// A type error elsewhere still emits; only a build that wrote nothing stops here.
		expect(existsSync(join(OUT, 'create-first-admin.js'))).toBe(true);
		expect(built.error).toBeUndefined();
	}, 240_000);

	afterAll(async () => {
		rmSync(OUT, { recursive: true, force: true });
		process.env.MONGODB_DB_NAME = DATABASE;
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 60_000);

	it('creates the first administrator and exits, then refuses a second run and exits', async () => {
		const first = await runScript(
			[join(OUT, 'create-first-admin.js'), '--email', 'first@saha-textile.test'],
			120_000,
		);
		expect(first.code).toBe(0);
		const second = await runScript(
			[join(OUT, 'create-first-admin.js'), '--email', 'first@saha-textile.test'],
			60_000,
		);
		expect(second.code).toBe(1);
	}, 200_000);

	it('runs the release steps and exits', async () => {
		const run = await runScript([join(OUT, 'release-steps.js'), '--without-search'], 180_000);
		expect(run.code).toBe(0);
	}, 200_000);
});
