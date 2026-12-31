import { randomUUID } from 'node:crypto';

import {
	type DocumentAsker,
	DocumentRenderError,
	type DocumentRenderRequest,
	type DocumentRendererPort,
	isLongDocument,
} from '@saha-textile/core-domain';
import { type Job, Queue, QueueEvents, QueueKeys, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { createRedisClient, type RedisConnectionConfig, redisConnectionOptions } from './redis-connection.js';
import { queueTelemetry } from './telemetry';

/**
 * Business documents are drawn in the background worker (owner decision 2026-11-17), so the
 * browser never runs inside the API process: the API asks, waits for the PDF, and answers. One
 * queue of its own, so a burst of photo work never makes a staff member wait for a PDF.
 */
export const DOCUMENT_QUEUE_NAME = 'saha-textile-documents';
/**
 * Papers too long for one go, which are drawn in parts, one paper after another. They have a queue of their own so that a
 * short one never waits behind them: the worker that draws both gives it the next turn, after the part that is being drawn.
 */
export const LONG_DOCUMENT_QUEUE_NAME = 'saha-textile-long-documents';

/**
 * What a job carries: enough to find out why one failed, and nothing of the page. No title either: a statement's names
 * the person it is for, and a failed job is kept for a day.
 */
interface RenderJobData {
	kind: string;
	/** How long its page is. */
	tableRows: number;
	letters: number;
	/** How many papers the file holds, where they are several. */
	papers?: number;
}

interface RenderJobResult {
	/** Where the PDF waits for the API. */
	key: string;
}

/** The page to draw, as it waits for the worker. */
interface WaitingPage extends Omit<DocumentRenderRequest, 'assets' | 'kind'> {
	/** File bytes travel as base64: the page is kept as JSON. */
	assets: Array<{ path: string; contentType: string; data: string }>;
}

/**
 * The page and its PDF never go into the job. BullMQ writes a job's result into the queue's list of events as well, which
 * holds about 10,000 of them, so every PDF stayed in Redis: 112 invoices filled the 192 MB of a server, and then nothing
 * could be queued any more (measured on 31 Dec 2026). Each has a key of its own instead, which ends by itself and is
 * deleted once it is read. A job's id is random, so nobody can name another one's key.
 */
const pageKey = (jobId: string): string => `${DOCUMENT_QUEUE_NAME}:page:${jobId}`;
/**
 * Several papers of one file wait under a key with another name. While a release is under way, a worker of the version before
 * may take the job: it finds no page and says so, and doesn't print the first paper as if it were all of them.
 */
const papersKey = (jobId: string): string => `${DOCUMENT_QUEUE_NAME}:papers:${jobId}`;
const pdfKey = (jobId: string): string => `${DOCUMENT_QUEUE_NAME}:pdf:${jobId}`;
/** Whoever asks for a long paper has this key for as long as they wait. The worker looks for it between two parts. */
const askedKey = (jobId: string): string => `${DOCUMENT_QUEUE_NAME}:asked:${jobId}`;
/** How often it looks. */
const LOOK_EVERY_MS = 1_000;

/** How long a PDF waits for the API that asked for it, which reads it as soon as the job has ended. */
const PDF_KEPT_MS = 120_000;

/** Reads what waits under a key, and lets go of it. It ends by itself where the deletion doesn't get through. */
async function take(redis: Redis, key: string): Promise<Uint8Array> {
	const found = await redis.getBuffer(key);
	if (!found) throw new DocumentRenderError('document_too_slow', `${key} had ended`);
	void redis.unlink(key).catch(() => undefined);
	return new Uint8Array(found);
}

/** The client for those keys. The queue's own connection reports a Redis that is away. */
function keysClient(config: RedisConnectionConfig): Redis {
	const redis = createRedisClient(config, 'documents');
	redis.on('error', () => undefined);
	return redis;
}

/**
 * Nobody waits twice: a render is tried once (the person can press again). A finished job stays a minute, long enough
 * for the API to learn of it. Failures stay a day for debugging.
 */
const JOB_OPTIONS = {
	attempts: 1,
	removeOnComplete: { age: 60 },
	removeOnFail: { age: 86_400 },
} as const;

/** BullMQ's own words for the two. */
const STALLED = /stalled more than/;
const TIMED_OUT = /timed out before finishing/;

/**
 * What went wrong in the worker, by its name again: BullMQ carries a failure over as its message alone. A job is "stalled"
 * when the worker that drew it is gone, and the wait "timed out" when none has taken or ended it.
 */
const failure = (error: unknown): unknown => {
	if (error instanceof DocumentRenderError) return error;
	const said = error instanceof Error ? error.message : '';
	if (said === 'document_too_large' || STALLED.test(said)) return new DocumentRenderError('document_too_large');
	if (said === 'document_too_slow' || TIMED_OUT.test(said)) return new DocumentRenderError('document_too_slow');
	return error;
};

interface Line {
	queue: Queue<RenderJobData, RenderJobResult>;
	events: QueueEvents;
}

/** Ends the wait when whoever asked has gone. */
const goneFrom = (asker: DocumentAsker): Promise<never> =>
	new Promise((_, end) => {
		const { gone } = asker;
		const left = () => end(new DocumentRenderError('document_too_slow', 'nobody waits for it any more'));
		if (gone?.aborted) left();
		else gone?.addEventListener('abort', left, { once: true });
	});

/** The API side: hands a document to the worker and waits for its PDF. */
export class BullMqDocumentRenderer implements DocumentRendererPort {
	/** A queue and its events, by the queue's name. */
	private readonly lines = new Map<string, Line>();
	private keys: Redis | null = null;

	constructor(
		private readonly config: RedisConnectionConfig,
		private readonly waitMs = 45_000,
		/** For a paper that is drawn in parts. */
		private readonly longWaitMs = waitMs,
	) {}

	/** Connects on first use, so an API that never makes a PDF never opens these connections. */
	private connect(name: string): Line & { keys: Redis } {
		let line = this.lines.get(name);
		if (!line) {
			line = {
				queue: new Queue<RenderJobData, RenderJobResult>(name, {
					connection: redisConnectionOptions(this.config),
					defaultJobOptions: JOB_OPTIONS,
					telemetry: queueTelemetry,
				}),
				events: new QueueEvents(name, { connection: redisConnectionOptions(this.config) }),
			};
			this.lines.set(name, line);
		}
		this.keys ??= keysClient(this.config);
		return { ...line, keys: this.keys };
	}

	async renderPdf(request: DocumentRenderRequest, asker: DocumentAsker = {}): Promise<Uint8Array> {
		const long = isLongDocument(request);
		const waitMs = asker.waitsMs ?? (long ? this.longWaitMs : this.waitMs);
		const { queue, events, keys } = this.connect(long ? LONG_DOCUMENT_QUEUE_NAME : DOCUMENT_QUEUE_NAME);
		await events.waitUntilReady();
		const { kind, assets, ...page } = request;
		const waiting: WaitingPage = {
			...page,
			assets: assets.map((asset) => ({ ...asset, data: Buffer.from(asset.data).toString('base64') })),
		};
		const jobId = randomUUID();
		const papers = [page, ...(page.more ?? [])];
		const waitsAt = papers.length > 1 ? papersKey(jobId) : pageKey(jobId);
		// They last as long as this wait: a document nobody waits for any more isn't drawn.
		await keys.set(waitsAt, JSON.stringify(waiting), 'PX', waitMs);
		if (long) await keys.set(askedKey(jobId), '1', 'PX', waitMs);
		const all = papers.map(({ html }) => html).join('');
		const job = await queue.add(
			'render-pdf',
			{
				kind,
				tableRows: all.split('<tr').length - 1,
				letters: all.length,
				...(papers.length > 1 ? { papers: papers.length } : {}),
			},
			{ jobId },
		);
		try {
			const { key } = (await Promise.race([
				job.waitUntilFinished(events, waitMs),
				goneFrom(asker),
			])) as RenderJobResult;
			return await take(keys, key);
		} catch (error) {
			// Nobody waits for it any more: one still in the queue is taken out (one being drawn ends by itself, a long one
			// before its next part, and a failed one stays for its day).
			if (asker.gone?.aborted || (error instanceof Error && TIMED_OUT.test(error.message))) {
				void keys.unlink(waitsAt, askedKey(jobId)).catch(() => undefined);
				await job.remove().catch(() => undefined);
			}
			throw failure(error);
		}
	}

	async close(): Promise<void> {
		await Promise.all([...this.lines.values()].flatMap(({ queue, events }) => [events.close(), queue.close()]));
		this.keys?.disconnect();
	}
}

/** Whoever asked for a long paper, as its worker knows of them: how long they still wait, and that they have gone. */
async function askerOf(keys: Redis, jobId: string): Promise<Required<DocumentAsker> & { done: () => void }> {
	const key = askedKey(jobId);
	const gone = new AbortController();
	let drawing = true;
	let timer: NodeJS.Timeout;
	const look = async () => {
		const there = await keys.exists(key).catch(() => 1);
		if (!there) gone.abort();
		else if (drawing) timer = setTimeout(() => void look(), LOOK_EVERY_MS);
	};
	const waitsMs = Math.max(0, await keys.pttl(key));
	timer = setTimeout(() => void look(), LOOK_EVERY_MS);
	return {
		gone: gone.signal,
		waitsMs,
		done: () => {
			drawing = false;
			clearTimeout(timer);
		},
	};
}

/** The worker side: draws each document with the renderer it is given (Chromium in the image). */
function documentWorker(
	name: string,
	config: RedisConnectionConfig,
	renderer: DocumentRendererPort,
	concurrency: number,
): Worker<RenderJobData, RenderJobResult> {
	const keys = keysClient(config);
	const worker = new Worker<RenderJobData, RenderJobResult>(
		name,
		async (job: Job<RenderJobData, RenderJobResult>) => {
			const jobId = String(job.id);
			const waitsAt = job.data.papers ? papersKey(jobId) : pageKey(jobId);
			const page = JSON.parse(Buffer.from(await take(keys, waitsAt)).toString()) as WaitingPage;
			const asker = name === LONG_DOCUMENT_QUEUE_NAME ? await askerOf(keys, jobId) : undefined;
			const request = {
				...page,
				kind: job.data.kind,
				assets: page.assets.map((asset) => ({
					...asset,
					data: new Uint8Array(Buffer.from(asset.data, 'base64')),
				})),
			};
			const pdf = await (asker
				? renderer.renderPdf(request, asker).finally(asker.done)
				: renderer.renderPdf(request));
			const key = pdfKey(jobId);
			await keys.set(key, Buffer.from(pdf), 'PX', PDF_KEPT_MS);
			return { key };
		},
		{
			connection: redisConnectionOptions(config),
			concurrency,
			telemetry: queueTelemetry,
			// A document that took its worker down with it is not given to the next one.
			maxStalledCount: 0,
		},
	);
	worker.once('closed', () => keys.disconnect());
	return worker;
}

export const startDocumentWorker = (config: RedisConnectionConfig, renderer: DocumentRendererPort, concurrency = 2) =>
	documentWorker(DOCUMENT_QUEUE_NAME, config, renderer, concurrency);

/** One long paper after another: while one is drawn, its page and its finished parts are in this program's memory. */
export const startLongDocumentWorker = (config: RedisConnectionConfig, renderer: DocumentRendererPort) =>
	documentWorker(LONG_DOCUMENT_QUEUE_NAME, config, renderer, 1);

/**
 * Lets go of the PDFs that the list of events held before they had keys of their own, and of finished jobs past their time,
 * which BullMQ only removes when the next one ends. Events of the last two minutes stay, so no API misses the one it waits
 * for, and a second worker doing the same finds nothing left. The list goes first: that also works in a full Redis.
 */
export async function clearOldDocuments(config: RedisConnectionConfig): Promise<{ events: number; jobs: number }> {
	const keys = keysClient(config);
	let queue: Queue | null = null;
	try {
		// By Redis's own clock, which numbers the events.
		const [seconds] = await keys.time();
		const list = new QueueKeys().toKey(DOCUMENT_QUEUE_NAME, 'events');
		const events = await keys.xtrim(list, 'MINID', Number(seconds) * 1000 - PDF_KEPT_MS);
		queue = new Queue(DOCUMENT_QUEUE_NAME, { connection: redisConnectionOptions(config) });
		const finished = await queue.clean(PDF_KEPT_MS, 0, 'completed');
		const failed = await queue.clean(JOB_OPTIONS.removeOnFail.age * 1000, 0, 'failed');
		return { events, jobs: finished.length + failed.length };
	} finally {
		await queue?.close();
		keys.disconnect();
	}
}
