import 'reflect-metadata';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { CLOUD_WAIT_MS } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CloudChangeController } from './cloud-change.controller.js';
import { CloudChangeInterceptor, CloudConfirm } from './cloud-confirm.js';
import { CloudDescriber } from './cloud-describe.js';
import { LockService } from './lock.service.js';
import { SessionGuard } from './session.guard.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { setUpBy } from '../accounts/person.fixture.js';
import { DevicesStore } from '../devices/devices-store.js';
import { BalancingDescriber } from '../balancing/balancing-describe.js';
import { LayoutsService } from '../layouts/layouts.service.js';
import { ProductsService } from '../products/products.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { ServerDeployController } from '../projects/server-deploy.controller.js';
import { PushService } from '../push/push.service.js';
import { AccessCheck } from '../server-mode/access-check.js';
import { ServerSettings, readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * Review R5 F3 and F8 through Nest on a real Fastify server: Live deploy's Roll back and the phone's rollback sheet
 * send `{ allowBlank: [], action: 'rollback' }` to the deploy start, which on the console's server is described from
 * GitHub's release tags, waits 5 seconds and runs once with its token and the device check. GitHub is a stubbed fetch.
 */
const PIN = '135790';
const URL = '/api/projects/saha-textile/repos/saha-textile/server-deploy/production';
const ROLLBACK = { allowBlank: [], action: 'rollback' };
const repo = {
	id: 'saha-textile',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile', keyId: 'gh' },
	environments: [{ name: 'production', label: 'Production', cloudId: 'do', domains: [], branch: '' }],
};
const projects = {
	repository: () => ({ project: { id: 'saha-textile', keys: [{ id: 'gh' }] }, repo }),
	valueOf: async () => 'gh-key',
	rotation: () => ({}),
	setRotation: () => undefined,
	freezesNow: () => [],
};
const push = { changeMade: vi.fn(async () => 1) };
const sent: { method: string; url: string }[] = [];

afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	sent.length = 0;
});

async function boot() {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-deploy-nest-'));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			sent.push({ method: init?.method ?? 'GET', url });
			if (init?.method === 'POST') return new Response(null, { status: 204 });
			if (url.includes('/git/matching-refs/tags/production-'))
				return Response.json(
					['production-20261206-120000-4b1c9e2a', 'production-20261201-120000-0123abcd'].map((name) => ({
						ref: `refs/tags/${name}`,
						object: { type: 'commit', sha: name.slice(-8) },
					})),
				);
			return Response.json({});
		}),
	);
	@Module({
		controllers: [CloudChangeController, ServerDeployController],
		providers: [
			{ provide: ServerSettings, useValue: readServerEnv({ CONSOLE_MODE: 'server' }) },
			ConsoleStore,
			AccountsStore,
			LockService,
			DevicesStore,
			AccessCheck,
			{ provide: ProductsService, useValue: {} },
			{ provide: ProjectsService, useValue: projects },
			{ provide: PushService, useValue: push },
			{ provide: LayoutsService, useValue: {} },
			{ provide: BalancingDescriber, useValue: { describe: async () => ({}) } },
			CloudDescriber,
			CloudConfirm,
			{ provide: APP_GUARD, useClass: SessionGuard },
			{ provide: APP_INTERCEPTOR, useClass: CloudChangeInterceptor },
		],
	})
	class Parts {}
	const app = await NestFactory.create<NestFastifyApplication>(Parts, new FastifyAdapter(), { logger: false });
	await app.init();
	const session = setUpBy(app.get(LockService), PIN);
	const server = app.getHttpAdapter().getInstance();
	const call = (url: string, payload: object, more: Record<string, string> = {}) =>
		server.inject({
			method: 'POST',
			url,
			payload,
			headers: { 'x-console-session': session, host: 'console.sahatextile.com', ...more },
		});
	return { app, call };
}

describe('a rollback from Live deploy or the phone’s sheet on the console’s server (R5 F8)', () => {
	it('is described, waits 5 s, and rolls back once with its token and the device check', async () => {
		const { app, call } = await boot();
		try {
			// Without a token it is refused, and GitHub is never asked to start anything.
			expect((await call(URL, { ...ROLLBACK, pin: PIN, confirm: 'production' })).statusCode).toBe(428);
			const preview = await call('/api/cloud-change', { method: 'POST', path: URL, body: ROLLBACK });
			expect(preview.statusCode).toBe(200);
			const told = preview.json<{ applies: boolean; token: string; rows: unknown[]; means: string }>();
			expect(told.applies).toBe(true);
			expect(told.rows).toEqual([
				{
					label: 'Production',
					now: { text: 'production-20261206-120000-4b1c9e2a', chip: null },
					after: { text: 'production-20261201-120000-0123abcd (the previous release)', chip: null },
				},
			]);
			expect(told.means).toBe(
				'Production swaps production-20261201-120000-0123abcd back in from the images on its servers',
			);
			const early = await call(
				URL,
				{ ...ROLLBACK, pin: PIN, confirm: 'production' },
				{ 'x-console-confirm': told.token },
			);
			expect(early.statusCode).toBe(425);
			const shown = Date.now();
			vi.spyOn(Date, 'now').mockReturnValue(shown + CLOUD_WAIT_MS + 1);
			// The same token never stands for a deploy instead.
			const other = await call(URL, { allowBlank: [], pin: PIN }, { 'x-console-confirm': told.token });
			expect(other.statusCode).toBe(403);
			expect(sent.filter((s) => s.method === 'POST')).toEqual([]);
			const done = await call(
				URL,
				{ ...ROLLBACK, pin: PIN, confirm: 'production' },
				{ 'x-console-confirm': told.token },
			);
			expect(done.statusCode).toBe(202);
			expect(sent.filter((s) => s.method === 'POST').map((s) => s.url)).toEqual([
				'https://api.github.com/repos/Kaizer-Systems/saha-textile/actions/workflows/deploy.yml/dispatches',
			]);
			expect(push.changeMade).toHaveBeenCalledWith(
				expect.objectContaining({
					vendor: 'Production',
					named: 'Production: roll back to the previous release',
				}),
				null,
				null,
			);
		} finally {
			await app.close();
		}
	});
});
