import 'reflect-metadata';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AttentionService } from './attention.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { VendorReadsService } from './vendor-reads.service.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { ServerSettings, readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * Owner msg 66 on a real Fastify server: a removal sends its device check as a JSON body on DELETE, which Fastify
 * reads, so the console's server refuses one without it and takes one with it.
 */

const PIN = '482913';
const removeKey = vi.fn(async () => undefined);

afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	removeKey.mockClear();
});

async function boot(): Promise<{ app: NestFastifyApplication; session: string }> {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-settings-nest-'));
	const store = new ConsoleStore();
	const lock = new LockService(store);
	const session = lock.setup(PIN);
	@Module({
		controllers: [ProjectsController],
		providers: [
			{ provide: ProjectsService, useValue: { removeKey } },
			{ provide: VendorReadsService, useValue: {} },
			{ provide: AttentionService, useValue: { forget: () => undefined } },
			{ provide: ConsoleStore, useValue: store },
			{ provide: KeySourceService, useValue: {} },
			{ provide: LockService, useValue: lock },
			{ provide: ServerSettings, useValue: readServerEnv({ CONSOLE_MODE: 'server' }) },
		],
	})
	class SettingsParts {}
	const app = await NestFactory.create<NestFastifyApplication>(SettingsParts, new FastifyAdapter(), {
		logger: false,
	});
	await app.init();
	await app.getHttpAdapter().getInstance().ready();
	return { app, session };
}

describe('a removal’s device check on the console’s server, over HTTP', () => {
	it('is read from the DELETE request’s JSON body', async () => {
		const { app, session } = await boot();
		const send = (payload?: unknown) =>
			app.inject({
				method: 'DELETE',
				url: '/api/projects/acme/keys/do',
				headers: { 'x-console-session': session, ...(payload ? { 'content-type': 'application/json' } : {}) },
				...(payload ? { payload: JSON.stringify(payload) } : {}),
			});
		expect((await send()).statusCode).toBe(400);
		expect((await send({ pin: '000000' })).statusCode).toBe(403);
		expect(removeKey).not.toHaveBeenCalled();
		const ok = await send({ pin: PIN });
		expect(ok.statusCode).toBe(200);
		expect(removeKey).toHaveBeenCalledWith('acme', 'do');
		await app.close();
	});
});
