import { DocumentRenderError, type DocumentRenderRequest, type DocumentRendererPort } from '@saha-textile/core-domain';
import { type Job, Queue, QueueEvents, Worker } from 'bullmq';

import { type RedisConnectionConfig, redisConnectionOptions } from './redis-connection.js';
import { queueTelemetry } from './telemetry';

/**
 * Business documents are drawn in the background worker (owner decision 2026-11-17), so the
 * browser never runs inside the API process: the API asks, waits for the PDF, and answers. One
 * queue of its own, so a burst of photo work never makes a staff member wait for a PDF.
 */
export const DOCUMENT_QUEUE_NAME = 'saha-textile-documents';

interface RenderJobData {
	html: string;
	/** File bytes travel as base64: BullMQ stores job data as JSON in Redis. */
	assets: Array<{ path: string; contentType: string; data: string }>;
	kind: string;
	title: string;
	author: string;
	page: DocumentRenderRequest['page'];
	/** The page foot (page x of y, an e-invoice's QR band): it must reach the worker too. */
	footerHtml?: string;
}

interface RenderJobResult {
	pdf: string;
}

/**
 * Nobody waits twice: a render is tried once (the person can press again), and its PDF is kept
 * only a minute, long enough for the API to read it back. Failures stay a day for debugging.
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
	const said = error instanceof Error ? error.message : '';
	if (said === 'document_too_large' || STALLED.test(said)) return new DocumentRenderError('document_too_large');
	if (said === 'document_too_slow' || TIMED_OUT.test(said)) return new DocumentRenderError('document_too_slow');
	return error;
};

/** The API side: hands a document to the worker and waits for its PDF. */
export class BullMqDocumentRenderer implements DocumentRendererPort {
	private queue: Queue<RenderJobData, RenderJobResult> | null = null;
	private events: QueueEvents | null = null;

	constructor(
		private readonly config: RedisConnectionConfig,
		private readonly waitMs = 45_000,
	) {}

	/** Connects on first use, so an API that never makes a PDF never opens these connections. */
	private connect(): { queue: Queue<RenderJobData, RenderJobResult>; events: QueueEvents } {
		this.queue ??= new Queue<RenderJobData, RenderJobResult>(DOCUMENT_QUEUE_NAME, {
			connection: redisConnectionOptions(this.config),
			defaultJobOptions: JOB_OPTIONS,
			telemetry: queueTelemetry,
		});
		this.events ??= new QueueEvents(DOCUMENT_QUEUE_NAME, { connection: redisConnectionOptions(this.config) });
		return { queue: this.queue, events: this.events };
	}

	async renderPdf(request: DocumentRenderRequest): Promise<Uint8Array> {
		const { queue, events } = this.connect();
		await events.waitUntilReady();
		const job = await queue.add('render-pdf', {
			html: request.html,
			assets: request.assets.map((asset) => ({
				path: asset.path,
				contentType: asset.contentType,
				data: Buffer.from(asset.data).toString('base64'),
			})),
			kind: request.kind,
			title: request.title,
			author: request.author,
			page: request.page,
			...(request.footerHtml ? { footerHtml: request.footerHtml } : {}),
		});
		try {
			const result = (await job.waitUntilFinished(events, this.waitMs)) as RenderJobResult;
			return new Uint8Array(Buffer.from(result.pdf, 'base64'));
		} catch (error) {
			// Nobody waits for it any more: one still in the queue is taken out (one being drawn ends by itself, and a
			// failed one stays for its day).
			if (error instanceof Error && TIMED_OUT.test(error.message)) await job.remove().catch(() => undefined);
			throw failure(error);
		}
	}

	async close(): Promise<void> {
		await Promise.all([this.events?.close(), this.queue?.close()]);
	}
}

/** The worker side: draws each document with the renderer it is given (Chromium in the image). */
export function startDocumentWorker(
	config: RedisConnectionConfig,
	renderer: DocumentRendererPort,
	concurrency = 2,
): Worker<RenderJobData, RenderJobResult> {
	return new Worker<RenderJobData, RenderJobResult>(
		DOCUMENT_QUEUE_NAME,
		async (job: Job<RenderJobData, RenderJobResult>) => {
			const pdf = await renderer.renderPdf({
				html: job.data.html,
				assets: job.data.assets.map((asset) => ({
					path: asset.path,
					contentType: asset.contentType,
					data: new Uint8Array(Buffer.from(asset.data, 'base64')),
				})),
				kind: job.data.kind,
				title: job.data.title,
				author: job.data.author,
				page: job.data.page,
				...(job.data.footerHtml ? { footerHtml: job.data.footerHtml } : {}),
			});
			return { pdf: Buffer.from(pdf).toString('base64') };
		},
		{
			connection: redisConnectionOptions(config),
			concurrency,
			telemetry: queueTelemetry,
			// A document that took its worker down with it is not given to the next one.
			maxStalledCount: 0,
		},
	);
}
