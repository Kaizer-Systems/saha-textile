import { ServiceUnavailableException } from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';

import { SessionRefusal } from '../auth/session-refusal';
import { codedRefusal } from './coded-refusal';

/** The longest wait for a turn. The edge gives up on the API after 60 s. */
const WAIT_MS = 30_000;
/** The longest a body may take to come in once it is its turn: a slow line doesn't keep the others out. */
const BODY_MS = 10_000;
/** The longest the work with its rows may take: the edge has given up on it by then, and one that hangs keeps nobody out. */
const WORK_MS = 60_000;

interface Turn {
	/** Lets the next one have its turn. A second call does nothing. */
	over(): void;
	/** The body has come in and the route's work begins: the turn lasts until that is done, for the rows are there until then. */
	begins(): void;
	working: boolean;
}
const turns = new WeakMap<FastifyRequest, Turn>();

/** Gives a large request's turn to the next one. Any other request has none to give. */
const turnOver = (request: FastifyRequest): void => turns.get(request)?.over();

/**
 * Large requests take turns: a list sent to become a file, a file of books to import. The rows of one of 20,000 fill this
 * container's memory from the moment they are read until their file is written, and three at once ended an API of 512 MB
 * (measured on 31 Dec 2026). So the turn comes before the body is read, and one that waits holds a connection, not its rows.
 *
 * It holds on the routes that name a limit of their own (`bodyLimitFromRouteConfig`), for a request larger than every other
 * route takes: there the size is known, but not yet which format is asked for. A smaller one never waits.
 *
 * The guards come after the body, so whoever isn't signed in is refused here already, with their words: a stranger neither
 * has a body read nor keeps the others waiting.
 */
export class LargeRequests {
	/** Those before the next large request: each takes this container's own memory. */
	private before: Promise<void> = Promise.resolve();

	constructor(
		private readonly signedIn: (request: FastifyRequest) => Promise<boolean>,
		private readonly waitMs = WAIT_MS,
		private readonly bodyMs = BODY_MS,
		private readonly workMs = WORK_MS,
	) {}

	attach(instance: Pick<FastifyInstance, 'addHook'>): void {
		instance.addHook('onRoute', (route) => this.inTurn(route));
	}

	private inTurn(route: RouteOptions): void {
		const { bodyLimit } = (route.config ?? {}) as { bodyLimit?: unknown };
		if (typeof bodyLimit !== 'number') return;
		// After the request limit, which counts one before it waits, and before the body is read.
		route.preParsing = async (request, reply) => {
			const said = request.headers['content-length'];
			// One that doesn't say its size counts as large.
			if (said !== undefined && Number(said) <= (request.server.initialConfig.bodyLimit as number)) return;
			const left = new Promise<void>((gone) => reply.raw.once('close', gone));
			if (!(await this.signedIn(request))) throw new SessionRefusal('session_missing', 'Authentication required');
			await this.wait(request, reply, left);
		};
		const work = route.handler;
		route.handler = async function (request, reply) {
			// From here on the work gives the turn back, also when its caller has left: its rows are still there until then.
			turns.get(request)?.begins();
			try {
				return await work.call(this, request, reply);
			} finally {
				turnOver(request);
			}
		};
	}

	private async wait(request: FastifyRequest, reply: FastifyReply, left: Promise<void>): Promise<void> {
		let waits = true;
		const turn = new Promise<'turn'>((comes) => {
			const next = () =>
				new Promise<void>((over) => {
					if (!waits) return over();
					// Stopped with the turn: while it runs it holds on to the request, so the rows of the turns before would
					// stay in memory together.
					let long = setTimeout(over, this.bodyMs).unref();
					const own: Turn = {
						over: () => {
							clearTimeout(long);
							over();
						},
						begins: () => {
							own.working = true;
							clearTimeout(long);
							long = setTimeout(over, this.workMs).unref();
						},
						working: false,
					};
					turns.set(request, own);
					comes('turn');
				});
			this.before = this.before.then(next);
		});
		let late: NodeJS.Timeout | undefined;
		const came = await Promise.race([
			left.then(() => 'left' as const),
			turn,
			new Promise<'late'>((wait) => (late = setTimeout(() => wait('late'), this.waitMs))),
		]);
		clearTimeout(late);
		if (came !== 'turn') {
			waits = false;
			// Its turn may have come at this very moment.
			turnOver(request);
			if (came === 'late')
				throw new ServiceUnavailableException(
					codedRefusal('large_request_waited', 'Too many large requests at once', 'request'),
				);
			// Nobody reads an answer, and nothing is left to read of the body.
			void reply.hijack();
			return;
		}

		// Its caller left while the body came in, or the body couldn't be read: no work begins that gives the turn back.
		void left.then(() => {
			if (!turns.get(request)?.working) turnOver(request);
		});
	}
}
