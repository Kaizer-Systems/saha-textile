import cookie from '@fastify/cookie';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoAdminUserAuthRepository,
	MongoCustomerAuthRepository,
} from '@saha-textile/adapters-db-mongo';
import type { SessionAudience } from '@saha-textile/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AppModule } from '../../src/app.module';
import { SessionService } from '../../src/auth/session.service';
import { buildAdapter } from '../../src/bootstrap';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter';
import { attachRequestContext } from '../../src/common/request-context';
import { loadConfig } from '../../src/config/app-config';
import { CLUSTER_OPTIONS } from '../../src/infra/cluster/cluster-tokens';
import { bootOn, service } from './boot';

/**
 * Copies of the whole API on one test database, asked as a browser asks them: through the request's own context, its
 * cookies, the guards, the interceptors and the envelope of a refusal. Nothing listens on a port, and nothing that a copy
 * does by itself when it starts is run.
 */
export async function copiesOn(database: string, count: number): Promise<NestFastifyApplication[]> {
	const copies = [await bootOn(database)];
	const config = loadConfig();
	while (copies.length < count)
		copies.push(
			await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(config), buildAdapter(config), {
				logger: ['error'],
			}),
		);
	for (const copy of copies) {
		const instance = copy.getHttpAdapter().getInstance();
		attachRequestContext(instance);
		await copy.register(cookie);
		copy.useGlobalFilters(new HttpExceptionFilter());
		Object.assign(copy.get(CLUSTER_OPTIONS, { strict: false }) as object, { startupTasks: false });
		await copy.init();
		await instance.ready();
	}
	await keepRows();
	return copies;
}

/** The tests' day is another than the database server's: no row is taken for one whose time has passed. */
export async function keepRows(): Promise<void> {
	for (const collection of (await getMongoose().connection.db?.collections()) ?? [])
		for (const { name, expireAfterSeconds } of await collection.indexes())
			if (name && expireAfterSeconds !== undefined) await collection.dropIndex(name);
}

/** What the browser of a signed-in person sends with each request. */
export interface SignedIn {
	cookie: string;
	csrf: string;
}

/** A visitor of the shop who has not signed in. */
export const GUEST: SignedIn = { cookie: '', csrf: '' };

/** Signs someone in, as the sign-in page does once the password was right: into the admin, or into the shop. */
export async function signIn(
	copy: NestFastifyApplication,
	userId: string,
	audience: SessionAudience = 'admin',
): Promise<SignedIn> {
	const user =
		audience === 'admin'
			? await new MongoAdminUserAuthRepository().findAuthStateById(userId)
			: await new MongoCustomerAuthRepository().findAuthStateById(userId);
	if (!user) throw new Error(`nobody ${userId} in the ${audience}`);
	const cookies = new Map<string, string>();
	const reply = {
		setCookie(name: string, value: string) {
			cookies.set(name, value);
			return reply;
		},
	};
	const { csrfToken } = await service(copy, SessionService).establish({
		user: { role: null, permissionsVersion: 0, ...user },
		audience,
		reply: reply as unknown as FastifyReply,
		request: { headers: {}, ip: '127.0.0.1', cookies: {} } as unknown as FastifyRequest,
	});
	return { cookie: [...cookies].map((pair) => pair.join('=')).join('; '), csrf: csrfToken };
}

export interface Answer {
	status: number;
	body: unknown;
	/** The code and values of a refusal, as the screen finds its words by. */
	refusal: { code?: string; params?: Record<string, unknown> } | null;
}

/** One request of a signed-in person to one copy. */
export async function ask(
	copy: NestFastifyApplication,
	person: SignedIn,
	sent: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; body?: unknown; headers?: Record<string, string> },
): Promise<Answer> {
	const { statusCode, payload } = await copy.inject({
		method: sent.method ?? 'POST',
		url: sent.url,
		headers: {
			cookie: person.cookie,
			[loadConfig().cookies.csrfHeader]: person.csrf,
			...sent.headers,
		},
		...(sent.body === undefined ? {} : { payload: sent.body as object }),
	});
	const body: unknown = payload ? JSON.parse(payload) : null;
	const { error } = Object(body) as { error?: { issues?: { code?: string; params?: Record<string, unknown> }[] } };
	const issue = error?.issues?.[0];
	return {
		status: statusCode,
		body,
		refusal: error ? { code: issue?.code, ...(issue?.params ? { params: issue.params } : {}) } : null,
	};
}
