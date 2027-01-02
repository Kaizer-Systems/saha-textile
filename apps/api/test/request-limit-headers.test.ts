import 'reflect-metadata';

import { setTimeout as pause } from 'node:timers/promises';

import rateLimit from '@fastify/rate-limit';
import { Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HttpExceptionFilter } from '../src/common/http-exception.filter';
import { requestLimitOptions } from '../src/common/request-limit';
import { loadConfig } from '../src/config/app-config';

/**
 * What the general request limit says in its answers, by the names the admin's long exports read
 * (`REQUEST_LIMIT_HEADERS`), and that a refusal reaches the browser of another origin too.
 */

class Files {
	file() {
		return 'file';
	}
}
Post()(Files.prototype, 'file', Object.getOwnPropertyDescriptor(Files.prototype, 'file') as PropertyDescriptor);
Controller('admin/exports')(Files);
class FilesModule {}
Module({ controllers: [Files] })(FilesModule);

const ADMIN = 'https://admin.saha-textile.test';
let app: NestFastifyApplication;

beforeAll(async () => {
	const config = loadConfig({
		JWT_ACCESS_SECRET: 'a'.repeat(32),
		JWT_REFRESH_SECRET: 'b'.repeat(32),
		CSRF_SECRET: 'c'.repeat(32),
		RATE_LIMIT_MAX: '3',
		RATE_LIMIT_WINDOW: '1 second',
	});
	app = await NestFactory.create<NestFastifyApplication>(FilesModule, new FastifyAdapter(), { logger: false });
	// In the order the API itself has them.
	await app.register(rateLimit, requestLimitOptions(config));
	app.enableCors({ origin: [ADMIN], credentials: true, exposedHeaders: Object.values(REQUEST_LIMIT_HEADERS) });
	app.useGlobalFilters(new HttpExceptionFilter());
	await app.init();
	await app.getHttpAdapter().getInstance().ready();
});
afterAll(() => app.close());

describe('the answers of the request limit', () => {
	it('say how many calls are left and when the count begins anew, and a refusal after how long to call again', async () => {
		const { limit, left, endsIn, retryAfter } = REQUEST_LIMIT_HEADERS;
		const call = async () => {
			const answer = await app.inject({ method: 'POST', url: '/admin/exports', headers: { origin: ADMIN } });
			const { headers } = answer;
			expect(headers['access-control-allow-origin']).toBe(ADMIN);
			expect(headers['access-control-expose-headers']).toBe([limit, left, endsIn, retryAfter].join(', '));
			return [answer.statusCode, headers[limit], headers[left], headers[endsIn], headers[retryAfter]].map(String);
		};
		const answers = [await call(), await call(), await call(), await call()];
		expect(answers).toEqual([
			['201', '3', '2', '1', 'undefined'],
			['201', '3', '1', '1', 'undefined'],
			['201', '3', '0', '1', 'undefined'],
			['429', '3', '0', '1', '1'],
		]);
		// After as long as it said, a call goes through.
		await pause(1000);
		expect((await call()).slice(0, 3)).toEqual(['201', '3', '2']);
	});
});
