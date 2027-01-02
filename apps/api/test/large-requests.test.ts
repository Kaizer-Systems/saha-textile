import { once } from 'node:events';
import { type ClientRequest, type IncomingMessage, request as ask } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { Body, Controller, HttpException, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, RouteConfig, type NestFastifyApplication } from '@nestjs/platform-fastify';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionRefusal } from '../src/auth/session-refusal';
import { HttpExceptionFilter } from '../src/common/http-exception.filter';
import { LargeRequests } from '../src/common/large-requests';
import { bodyLimitFromRouteConfig } from '../src/common/route-body-limit';

/**
 * Large requests take turns before they are read (lead, 31 Dec 2026), on a real server with real connections: whether a turn
 * is given back when a caller leaves shows only there.
 */

const STAFF = 'staff';
const open: FastifyInstance[] = [];
afterEach(async () => {
	await Promise.all(open.splice(0).map((server) => server.close()));
});

/** A server with one route for files and one ordinary one. The work on a file goes on until the test ends it. */
async function shop({ waitMs, bodyMs, workMs }: { waitMs?: number; bodyMs?: number; workMs?: number } = {}) {
	const server = Fastify({ bodyLimit: 1_000, forceCloseConnections: true });
	open.push(server);
	const refused: unknown[] = [];
	server.setErrorHandler((error, _request, reply) => {
		refused.push(error);
		return reply.code(error instanceof HttpException ? error.getStatus() : 400).send('refused');
	});
	const read: string[] = [];
	server.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
		try {
			const sent = JSON.parse(body as string) as { name: string };
			read.push(sent.name);
			done(null, sent);
		} catch (error) {
			done(error as Error);
		}
	});
	server.addHook('onRoute', bodyLimitFromRouteConfig);
	const signedIn = vi.fn(async (request: FastifyRequest) => request.headers.cookie === STAFF);
	new LargeRequests(signedIn, waitMs, bodyMs, workMs).attach(server);
	const works = new Map<string, { request: FastifyRequest; ends(): void; fails(error: Error): void }>();
	server.post('/files', { config: { bodyLimit: 1_000_000 } }, async (request) => {
		const { name } = request.body as { name: string };
		await new Promise<void>((ends, fails) => works.set(name, { request, ends, fails }));
		return `${name} is made`;
	});
	server.post('/notes', async (request) => `${(request.body as { name: string }).name} is noted`);
	await server.listen({ port: 0, host: '127.0.0.1' });
	const { port } = server.server.address() as AddressInfo;

	const send = (path: string, headers: Record<string, string | number>) =>
		ask({
			port,
			host: '127.0.0.1',
			path,
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: STAFF, ...headers },
		});
	const answered = async (sent: ClientRequest) => {
		const [answer] = (await once(sent, 'response')) as [IncomingMessage];
		return [answer.statusCode, await text(answer)];
	};
	const bodyOf = (name: string, large = true) => JSON.stringify({ name, rows: 'x'.repeat(large ? 5_000 : 10) });
	/** Sent whole, and come in before the next one is sent. */
	const post = async (name: string, { path = '/files', large = true, cookie = STAFF } = {}) => {
		const body = bodyOf(name, large);
		const sent = send(path, { 'content-length': Buffer.byteLength(body), cookie });
		const answer = answered(sent);
		answer.catch(() => undefined);
		sent.end(body);
		await aMoment();
		return { sent, answer };
	};
	/** The work on a file, once it has begun. */
	const work = async (name: string) => {
		await vi.waitFor(() => expect([...works.keys()]).toContain(name));
		return works.get(name) as { request: FastifyRequest; ends(): void; fails(error: Error): void };
	};
	return { read, refused, signedIn, works, send, answered, bodyOf, post, work };
}

setFlagsFromString('--expose-gc');
/** Frees at once whatever nothing holds any more. */
const collect = runInNewContext('gc') as () => void;

/** Long enough for a request on this machine to have come in. */
const aMoment = () => new Promise((done) => setTimeout(done, 60));

/** A route for files as the API has them, with the API's own answer to a refusal. */
class Files {
	static read = 0;

	async file({ ms }: { ms: number }) {
		Files.read += 1;
		await new Promise((done) => setTimeout(done, ms));
		return { made: true };
	}
}
const file = Object.getOwnPropertyDescriptor(Files.prototype, 'file') as PropertyDescriptor;
Body()(Files.prototype, 'file', 0);
Post()(Files.prototype, 'file', file);
RouteConfig({ bodyLimit: 5_000_000 })(Files.prototype, 'file', file);
Controller('admin/files')(Files);
class FilesModule {}
Module({ controllers: [Files] })(FilesModule);

describe('large requests', () => {
	it('are read one at a time, in the order they came; a smaller one and an ordinary route never wait', async () => {
		const { read, signedIn, works, post, work } = await shop();
		const first = await post('first');
		const second = await post('second');
		const third = await post('third');
		expect(read).toEqual(['first']);

		const small = await post('small', { large: false });
		(await work('small')).ends();
		expect(await small.answer).toEqual([200, 'small is made']);
		const note = await post('note', { path: '/notes', large: false });
		expect(await note.answer).toEqual([200, 'note is noted']);
		expect(signedIn).toHaveBeenCalledTimes(3);

		(await work('first')).ends();
		expect(await first.answer).toEqual([200, 'first is made']);
		const next = await work('second');
		await aMoment();
		expect(works.has('third')).toBe(false);
		next.ends();
		expect(await second.answer).toEqual([200, 'second is made']);
		(await work('third')).ends();
		expect(await third.answer).toEqual([200, 'third is made']);
	});

	it('leave none of their rows behind once they are answered, or those of the next ones come on top', async () => {
		const { signedIn, works, post, work } = await shop();
		const answered = async (name: string) => {
			const { answer } = await post(name);
			const { request, ends } = await work(name);
			ends();
			expect(await answer).toEqual([200, `${name} is made`]);
			return new WeakRef(request.body as object);
		};
		const rows = [await answered('first'), await answered('second')];
		// What this test itself keeps of them.
		works.clear();
		signedIn.mockClear();
		await vi.waitFor(() => {
			collect();
			expect(rows.map((kept) => kept.deref() !== undefined)).toEqual([false, false]);
		});
	});

	it('count one that doesn’t say its size as large', async () => {
		const { read, send, answered, bodyOf, post, work } = await shop();
		await post('first');
		const unsaid = send('/files', { 'transfer-encoding': 'chunked' });
		const answer = answered(unsaid);
		unsaid.end(bodyOf('unsaid', false));
		await aMoment();
		expect(read).toEqual(['first']);
		(await work('first')).ends();
		(await work('unsaid')).ends();
		expect(await answer).toEqual([200, 'unsaid is made']);
	});

	it('of somebody who isn’t signed in are refused unread, and keep nobody waiting', async () => {
		const { read, refused, send, answered, post, work } = await shop();
		const slow = send('/files', { 'content-length': 5_000, cookie: 'nobody' });
		slow.on('error', () => undefined);
		slow.write('{"name":"stranger","rows":"');
		expect(await answered(slow)).toEqual([401, 'refused']);
		expect(refused).toEqual([expect.any(SessionRefusal)]);
		expect(refused[0]).toMatchObject({ reason: 'session_missing' });

		const staff = await post('staff');
		const stranger = await post('stranger', { cookie: 'nobody' });
		expect(await stranger.answer).toEqual([401, 'refused']);
		(await work('staff')).ends();
		expect(await staff.answer).toEqual([200, 'staff is made']);
		expect(read).toEqual(['staff']);
	});

	it('give the turn on when the caller leaves while waiting', async () => {
		const { read, post, work } = await shop();
		await post('first');
		const second = await post('second');
		const third = await post('third');
		second.sent.destroy();
		await aMoment();
		(await work('first')).ends();
		(await work('third')).ends();
		expect(await third.answer).toEqual([200, 'third is made']);
		expect(read).toEqual(['first', 'third']);
	});

	it('give the turn on when the caller leaves while the body comes in, or sends one that can’t be read', async () => {
		const { read, send, answered, post, work } = await shop();
		const half = send('/files', { 'content-length': 5_000 });
		half.on('error', () => undefined);
		half.write('{"name":"half","rows":"');
		await aMoment();
		await post('next');
		expect(read).toEqual([]);
		half.destroy();
		const next = await work('next');

		const broken = send('/files', { 'content-length': 5_000 });
		const answer = answered(broken);
		broken.end('x'.repeat(5_000));
		await aMoment();
		const last = await post('last');
		next.ends();
		expect((await answer)[0]).toBe(400);
		(await work('last')).ends();
		expect(await last.answer).toEqual([200, 'last is made']);
	});

	it('keep the turn of one whose caller left until its work is done, for its rows are there until then', async () => {
		const { works, post, work } = await shop();
		const first = await post('first');
		const second = await post('second');
		first.sent.destroy();
		await aMoment();
		expect(works.has('second')).toBe(false);
		(await work('first')).ends();
		(await work('second')).ends();
		expect(await second.answer).toEqual([200, 'second is made']);
	});

	it('give the turn on when the work fails', async () => {
		const { post, work } = await shop();
		const first = await post('first');
		const second = await post('second');
		(await work('first')).fails(new Error('no such sheet'));
		expect((await first.answer)[0]).toBe(400);
		(await work('second')).ends();
		expect(await second.answer).toEqual([200, 'second is made']);
	});

	it('keep the turn for as long as the work takes, however short a time a body has to come in', async () => {
		const { read, post, work } = await shop({ bodyMs: 100 });
		const first = await post('first');
		const second = await post('second');
		const long = await work('first');
		await new Promise((done) => setTimeout(done, 300));
		expect(read).toEqual(['first']);
		long.ends();
		expect(await first.answer).toEqual([200, 'first is made']);
		(await work('second')).ends();
		expect(await second.answer).toEqual([200, 'second is made']);
	});

	it('are refused with a code after the longest wait, and those behind still have their turn', async () => {
		const { read, refused, post, work } = await shop({ waitMs: 200 });
		await post('first');
		const second = await post('second');
		expect(await second.answer).toEqual([503, 'refused']);
		expect(refused).toMatchObject([{ response: { issues: [{ code: 'large_request_waited' }] } }]);
		const third = await post('third');
		(await work('first')).ends();
		(await work('third')).ends();
		expect(await third.answer).toEqual([200, 'third is made']);
		expect(read).toEqual(['first', 'third']);
	});

	it('don’t wait for ever behind a body that comes in slowly, nor behind work that hangs', async () => {
		const { read, send, post, work } = await shop({ bodyMs: 200, workMs: 300 });
		const slow = send('/files', { 'content-length': 5_000 });
		slow.on('error', () => undefined);
		slow.write('{"name":"slow","rows":"');
		await aMoment();
		await post('hangs');
		expect(read).toEqual([]);
		await work('hangs');
		const last = await post('last');
		(await work('last')).ends();
		expect(await last.answer).toEqual([200, 'last is made']);
		slow.destroy();
	});

	it('are answered by the API with the reason a screen reads: not signed in, or waited too long', async () => {
		const app = await NestFactory.create<NestFastifyApplication>(FilesModule, new FastifyAdapter(), {
			logger: false,
		});
		const server = app.getHttpAdapter().getInstance();
		server.addHook('onRoute', bodyLimitFromRouteConfig);
		new LargeRequests(async (request) => request.headers.cookie === STAFF, 100).attach(server);
		app.useGlobalFilters(new HttpExceptionFilter());
		await app.init();
		const send = async (cookie: string, ms = 0) =>
			await app.inject({
				method: 'POST',
				url: '/admin/files',
				headers: { cookie },
				payload: { ms, rows: 'x'.repeat(2_000_000) },
			});
		const stranger = await send('nobody');
		expect([stranger.statusCode, stranger.json().error.reason]).toEqual([401, 'session_missing']);
		expect(Files.read).toBe(0);

		const first = send(STAFF, 400);
		const waited = await send(STAFF);
		expect([waited.statusCode, waited.json().error.issues]).toEqual([
			503,
			[expect.objectContaining({ code: 'large_request_waited' })],
		]);
		expect((await first).statusCode).toBe(201);
		expect(Files.read).toBe(1);
		expect((await send(STAFF)).json()).toEqual({ made: true });
		await app.close();
	});
});
