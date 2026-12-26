import 'reflect-metadata';

import { generateKeyPairSync, sign } from 'node:crypto';

import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACCESS_HEADER, AccessCheck } from './access-check.js';
import { ConsoleModeController } from './console-mode.controller.js';
import { FleetRemote } from './fleet-remote.js';
import { InfisicalIdentity } from './infisical-identity.js';
import { ServerSettings, readServerEnv } from './server-env.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { ReaderMay, SessionGuard } from '../lock/session.guard.js';
import { RunnerClient } from '../runner/runner-client.js';

/**
 * The server-only parts wired by Nest on a real Fastify server, as main.ts and the console's module wire them:
 * the Access check is added before the server starts, and the keys come from Infisical at start. Cloudflare's key
 * list and Infisical are answered by a stubbed fetch, so nothing leaves this computer.
 */
@Module({
	controllers: [ConsoleModeController],
	providers: [
		{ provide: ServerSettings, useFactory: () => readServerEnv(process.env) },
		AccessCheck,
		InfisicalIdentity,
		FleetRemote,
		KeySourceService,
		RunnerClient,
	],
})
class ServerParts {}

/** Two reads behind the console's own session guard (always locked here): one marked for the Mac's Fleet token. */
@Controller('api')
class ReadRoutes {
	@ReaderMay()
	@Get('agents')
	agents(): { agents: never[] } {
		return { agents: [] };
	}

	@Get('projects')
	projects(): { projects: never[] } {
		return { projects: [] };
	}
}

@Module({
	controllers: [ReadRoutes],
	providers: [
		{ provide: ServerSettings, useFactory: () => readServerEnv(process.env) },
		{ provide: LockService, useValue: { valid: () => false } },
		AccessCheck,
		{ provide: APP_GUARD, useClass: SessionGuard },
	],
})
class ReaderParts {}

const TEAM = 'example-team';
const AUD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const head = b64({ alg: 'RS256', kid: 'k1' });
const signed = (claims: Record<string, unknown>) => {
	const part = b64({
		iss: `https://${TEAM}.cloudflareaccess.com`,
		aud: [AUD],
		exp: Date.now() / 1000 + 600,
		...claims,
	});
	return `${head}.${part}.${sign('sha256', Buffer.from(`${head}.${part}`), keys.privateKey).toString('base64url')}`;
};
const token = signed({});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('the server-only parts in a Nest app', () => {
	it('check Access on every request and read the keys from Infisical before the first answer', async () => {
		vi.stubEnv('CONSOLE_MODE', 'server');
		vi.stubEnv('CONSOLE_ACCESS_TEAM', TEAM);
		vi.stubEnv('CONSOLE_ACCESS_AUD', AUD);
		vi.stubEnv('CONSOLE_INFISICAL_CLIENT_ID', 'example-client-id');
		vi.stubEnv('CONSOLE_INFISICAL_CLIENT_SECRET', 'example-client-secret');
		vi.stubEnv('CONSOLE_INFISICAL_PROJECT_ID', 'example-project');
		vi.stubEnv('CONSOLE_INFISICAL_ENV', 'prod');
		const answers: Record<string, unknown> = {
			[`https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`]: {
				keys: [{ kid: 'k1', ...keys.publicKey.export({ format: 'jwk' }) }],
			},
			'https://app.infisical.com/api/v1/auth/universal-auth/login': {
				accessToken: 'example-token',
				expiresIn: 600,
			},
			'https://app.infisical.com/api/v4/secrets': {
				secrets: [{ secretKey: 'CONSOLE_GITHUB_TOKEN', secretValue: 'example-github-token' }],
			},
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => Response.json(answers[url.split('?')[0] as string] ?? {}, { status: 200 })),
		);
		const app = await NestFactory.create<NestFastifyApplication>(ServerParts, new FastifyAdapter(), {
			logger: false,
		});
		app.get(AccessCheck).install(app.getHttpAdapter().getInstance());
		await app.init();
		const server = app.getHttpAdapter().getInstance();
		try {
			expect(app.get(KeySourceService).get('CONSOLE_GITHUB_TOKEN')).toBe('example-github-token');
			expect((await server.inject({ url: '/api/console/mode' })).statusCode).toBe(401);
			const allowed = await server.inject({ url: '/api/console/mode', headers: { [ACCESS_HEADER]: token } });
			expect(allowed.json()).toEqual({
				mode: 'server',
				helper: false,
				infisical: true,
				infisicalWrites: false,
				access: true,
				fleetFromServer: false,
				today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			});
		} finally {
			await app.close();
		}
	});

	it('let the Mac’s Fleet token through the session guard on @ReaderMay() routes only', async () => {
		const reader = '0123456789abcdef0123456789abcdef.access';
		vi.stubEnv('CONSOLE_ACCESS_TEAM', TEAM);
		vi.stubEnv('CONSOLE_ACCESS_AUD', AUD);
		vi.stubEnv('CONSOLE_ACCESS_READER_ID', reader);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ keys: [{ kid: 'k1', ...keys.publicKey.export({ format: 'jwk' }) }] })),
		);
		const app = await NestFactory.create<NestFastifyApplication>(ReaderParts, new FastifyAdapter(), {
			logger: false,
		});
		app.get(AccessCheck).install(app.getHttpAdapter().getInstance());
		await app.init();
		const server = app.getHttpAdapter().getInstance();
		const read = async (url: string, value: string) => {
			const res = await server.inject({ url, headers: { [ACCESS_HEADER]: value } });
			return [res.statusCode, res.json<{ message?: string }>().message ?? 'read'];
		};
		try {
			const fromTheMac = signed({ common_name: reader });
			expect(await read('/api/agents', fromTheMac)).toEqual([200, 'read']);
			// Anywhere else the reader's token is refused, before the session is even looked at (review R5).
			expect(await read('/api/projects', fromTheMac)).toEqual([
				403,
				'The Fleet reader’s token only reads Fleet.',
			]);
			expect(await read('/api/agents', token)).toEqual([401, 'The console is locked.']);
			expect(await read('/api/agents', signed({ common_name: 'another-token.access' }))).toEqual([
				401,
				'The console is locked.',
			]);
		} finally {
			await app.close();
		}
	});
});
