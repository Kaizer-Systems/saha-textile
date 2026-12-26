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
import { ProductsController } from '../products/products.controller.js';
import { ProductsService } from '../products/products.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { PushService } from '../push/push.service.js';
import { AccessCheck } from '../server-mode/access-check.js';
import { ServerSettings, readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * The safeguard wired as the console wires it (round 7 Dec, part A), on a real Fastify server: the browser cannot skip
 * the 5 seconds, cannot use a token for another change, and the change keeps its own device check.
 */
const PIN = '135790';
const EDIT = '/api/projects/saha-textile/repos/saha-textile/products/dns/form/edit';
const now = new Map<string, unknown>([
	['type', 'A'],
	['name', 'ftp.sahatextile.com'],
	['content', '1.2.3.4'],
	['proxied', true],
	['ttl', 1],
]);
const products = {
	form: async () => ({
		state: 'ok',
		readAt: '',
		data: {
			type: 'form',
			picker: null,
			form: {
				key: 'edit',
				title: 'Edit',
				submit: 'Save record',
				fields: [...now].map(([key, value]) => ({ key, label: key, type: 'text', options: [], value })),
				cost: null,
				notes: [],
				confirmName: null,
				danger: false,
				blocked: null,
			},
		},
	}),
	readContext: async () => ({ state: 'ok', data: { zones: ['sahatextile.com'], key: 'k' } }),
	send: vi.fn(async () => ({ id: 'job-1' })),
};
const repo = {
	id: 'saha-textile',
	environments: [{ name: 'production', label: 'Production', domains: ['sahatextile.com'] }],
};
const push = { changeMade: vi.fn(async () => 1) };

async function boot(mode: 'server' | 'mac') {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-cloud-nest-'));
	@Module({
		controllers: [CloudChangeController, ProductsController],
		providers: [
			{ provide: ServerSettings, useValue: readServerEnv({ CONSOLE_MODE: mode }) },
			ConsoleStore,
			AccountsStore,
			LockService,
			DevicesStore,
			AccessCheck,
			{ provide: ProductsService, useValue: products },
			{ provide: ProjectsService, useValue: { repository: () => ({ project: {}, repo }) } },
			{ provide: PushService, useValue: push },
			{ provide: LayoutsService, useValue: { view: async () => ({ state: 'error', message: 'no' }) } },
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
	const call = (method: 'POST', url: string, payload: object, more: Record<string, string> = {}) =>
		server.inject({
			method,
			url,
			payload,
			headers: { 'x-console-session': session, host: 'console.sahatextile.com', ...more },
		});
	return { app, call };
}

afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
	products.send.mockClear();
	push.changeMade.mockClear();
});

const change = {
	id: 'rec-1',
	values: { type: 'A', name: 'ftp.sahatextile.com', content: '1.2.3.4', proxied: false, ttl: 1 },
};

describe('a cloud change on the console’s server, through Nest', () => {
	it('is refused without its token, before 5 s, or for another body; then runs once with the device check', async () => {
		const { app, call } = await boot('server');
		try {
			expect((await call('POST', EDIT, { ...change, pin: PIN })).statusCode).toBe(428);
			expect(products.send).not.toHaveBeenCalled();
			const told = await call('POST', '/api/cloud-change', { method: 'POST', path: EDIT, body: change });
			expect(told.statusCode).toBe(200);
			// The token was given before this moment, so 5 s from now is always past its wait, however slow the run.
			const shown = Date.now();
			const preview = told.json<{ token: string; rows: unknown[]; askedFrom: string }>();
			expect(preview.rows[0]).toEqual({
				label: 'Proxy',
				now: { text: 'proxied', chip: 'a' },
				after: { text: 'DNS only', chip: 'm' },
			});
			expect(preview.askedFrom).toBe('a browser not listed in Devices · console.sahatextile.com');
			const confirmed = { 'x-console-confirm': preview.token };
			expect((await call('POST', EDIT, { ...change, pin: PIN }, confirmed)).statusCode).toBe(425);
			vi.spyOn(Date, 'now').mockReturnValue(shown + CLOUD_WAIT_MS + 1);
			const other = { ...change, values: { ...change.values, proxied: true } };
			expect((await call('POST', EDIT, { ...other, pin: PIN }, confirmed)).statusCode).toBe(403);
			// A wrong PIN keeps the token for another try; the right one runs the change once.
			expect((await call('POST', EDIT, { ...change, pin: '000000' }, confirmed)).statusCode).toBe(403);
			const sent = await call('POST', EDIT, { ...change, pin: PIN }, confirmed);
			expect(sent.statusCode).toBe(202);
			expect(products.send).toHaveBeenCalledTimes(1);
			expect(push.changeMade).toHaveBeenCalledTimes(1);
			expect((await call('POST', EDIT, { ...change, pin: PIN }, confirmed)).statusCode).toBe(428);
		} finally {
			await app.close();
		}
	});

	it('changes nothing on the Mac', async () => {
		const { app, call } = await boot('mac');
		try {
			expect(
				(await call('POST', '/api/cloud-change', { method: 'POST', path: EDIT, body: change })).json(),
			).toEqual({
				applies: false,
			});
			expect((await call('POST', EDIT, { ...change, pin: PIN })).statusCode).toBe(202);
			expect(push.changeMade).not.toHaveBeenCalled();
		} finally {
			await app.close();
		}
	});
});
