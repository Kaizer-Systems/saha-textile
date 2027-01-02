import {
	type DocumentAsker,
	DRAWN_IN_ONE_GO,
	DocumentRenderError,
	type DocumentRenderRequest,
	cutBetweenRows,
} from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BullMqDocumentRenderer,
	clearOldDocuments,
	DOCUMENT_QUEUE_NAME,
	LONG_DOCUMENT_QUEUE_NAME,
	startDocumentWorker,
	startLongDocumentWorker,
} from '../src/bullmq-document-queue.js';

/** The keys the pages and PDFs wait under: what is in them now, and every command given. */
const keys = vi.hoisted(() => {
	const held = new Map<string, Buffer>();
	return {
		held,
		opened: vi.fn(),
		on: vi.fn(),
		set: vi.fn(async (key: string, value: string | Buffer, _px: string, _ms: number) => {
			held.set(key, Buffer.from(value));
			return 'OK';
		}),
		getBuffer: vi.fn(async (key: string) => held.get(key) ?? null),
		unlink: vi.fn(async (...gone: string[]) => gone.filter((key) => held.delete(key)).length),
		exists: vi.fn(async (key: string) => Number(held.has(key))),
		pttl: vi.fn(async (key: string) => (held.has(key) ? 40_000 : -2)),
		time: vi.fn(async () => ['1798718400', '250000']),
		xtrim: vi.fn(async (_list: string, _by: string, _from: number) => 7),
		disconnect: vi.fn(),
	};
});

const queue = vi.hoisted(() => {
	const waitUntilFinished = vi.fn(async (_events: unknown, _waitMs: number) => ({
		key: 'saha-textile-documents:pdf:7',
	}));
	const remove = vi.fn(async (): Promise<void> => undefined);
	return {
		opened: vi.fn(),
		eventsOpened: vi.fn(),
		workerStarted: vi.fn(),
		workerOnce: vi.fn(),
		clean: vi.fn(async (_grace: number, _limit: number, _type: string): Promise<string[]> => []),
		waitUntilReady: vi.fn(async () => undefined),
		waitUntilFinished,
		add: vi.fn(async (_name: string, _data: unknown, _options: { jobId: string }) => ({
			waitUntilFinished,
			remove,
		})),
		remove,
		close: vi.fn(async () => undefined),
		eventsClose: vi.fn(async () => undefined),
	};
});

vi.mock('../src/redis-connection.js', async (original) => ({
	...(await original<typeof import('../src/redis-connection.js')>()),
	createRedisClient: (...args: unknown[]) => {
		keys.opened(...args);
		return keys;
	},
}));
vi.mock('bullmq', async (original) => ({
	QueueKeys: (await original<typeof import('bullmq')>()).QueueKeys,
	Queue: class {
		add = queue.add;
		clean = queue.clean;
		close = queue.close;
		constructor(...args: unknown[]) {
			queue.opened(...args);
		}
	},
	QueueEvents: class {
		waitUntilReady = queue.waitUntilReady;
		close = queue.eventsClose;
		constructor(...args: unknown[]) {
			queue.eventsOpened(...args);
		}
	},
	Worker: class {
		once = queue.workerOnce;
		constructor(...args: unknown[]) {
			queue.workerStarted(...args);
		}
	},
}));

const redis = { host: '127.0.0.1', port: 6379, db: 3 };
const request: DocumentRenderRequest = {
	html: '<p>Receipt</p>',
	assets: [{ path: 'image.png', contentType: 'image/png', data: Uint8Array.of(4, 5) }],
	kind: 'receipt',
	title: 'Receipt',
	author: 'Saha Textile',
	page: { size: 'A4', landscape: false, marginMm: { top: 10, right: 10, bottom: 10, left: 10 } },
};
const { kind, ...page } = request;
const waitingPage = { ...page, assets: [{ ...request.assets[0], data: 'BAU=' }] };
/** A promise, and the two ways to end it. */
function later<T>() {
	let resolve!: (value: T) => void;
	let reject!: (why: unknown) => void;
	const promise = new Promise<T>((done, failed) => {
		resolve = done;
		reject = failed;
	});
	return { promise, resolve, reject };
}
/** One that is drawn in parts. */
const longRequest: DocumentRenderRequest = {
	...request,
	html: cutBetweenRows(
		'<table><tbody>',
		Array.from({ length: DRAWN_IN_ONE_GO }, () => '<tr><td>Tant</td></tr>'),
		'</tbody></table>',
	),
};
const PDF_KEY = 'saha-textile-documents:pdf:7';

beforeEach(() => {
	vi.clearAllMocks();
	keys.held.clear();
	keys.held.set(PDF_KEY, Buffer.of(1, 2, 3));
});

describe('BullMqDocumentRenderer', () => {
	it('opens no Redis connections before submitting a render', async () => {
		await new BullMqDocumentRenderer(redis).close();
		expect(queue.opened).not.toHaveBeenCalled();
		expect(queue.eventsOpened).not.toHaveBeenCalled();
		expect(keys.opened).not.toHaveBeenCalled();
		expect(queue.close).not.toHaveBeenCalled();
		expect(queue.eventsClose).not.toHaveBeenCalled();
	});

	it('reuses its connection, waits for the right job, and returns the PDF bytes', async () => {
		const renderer = new BullMqDocumentRenderer({ ...redis, password: 'test-redis-value' }, 750);
		for (let render = 0; render < 2; render += 1) {
			keys.held.set(PDF_KEY, Buffer.of(1, 2, 3));
			await expect(renderer.renderPdf(request)).resolves.toEqual(Uint8Array.of(1, 2, 3));
		}
		expect(queue.opened).toHaveBeenCalledExactlyOnceWith(
			DOCUMENT_QUEUE_NAME,
			expect.objectContaining({
				connection: { ...redis, password: 'test-redis-value', maxRetriesPerRequest: null },
				defaultJobOptions: { attempts: 1, removeOnComplete: { age: 60 }, removeOnFail: { age: 86_400 } },
			}),
		);
		expect(queue.eventsOpened).toHaveBeenCalledTimes(1);
		expect(queue.waitUntilReady).toHaveBeenCalledBefore(queue.add);
		expect(keys.opened).toHaveBeenCalledExactlyOnceWith({ ...redis, password: 'test-redis-value' }, 'documents');
		expect(queue.waitUntilFinished).toHaveBeenCalledWith(
			expect.objectContaining({ close: queue.eventsClose }),
			750,
		);
		await renderer.close();
		expect(queue.close).toHaveBeenCalledTimes(1);
		expect(queue.eventsClose).toHaveBeenCalledTimes(1);
		expect(keys.disconnect).toHaveBeenCalledTimes(1);
	});

	it('puts the page under a key of its own for as long as it waits, and only says in the job how long it is', async () => {
		const html = '<table><tr><td>Tant</td></tr><tr><td>Jamdani</td></tr></table>';
		await new BullMqDocumentRenderer(redis, 750).renderPdf({ ...request, html, title: 'Ledger: Rina Ghosh' });
		const [key, value, , lasts] = keys.set.mock.calls[0] ?? [];
		const [, data, options] = queue.add.mock.calls[0] ?? [];
		expect(key).toBe(`saha-textile-documents:page:${options?.jobId}`);
		// Nobody can work out the next one from this one.
		expect(options?.jobId).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
		expect(JSON.parse(String(value))).toEqual({ ...waitingPage, html, title: 'Ledger: Rina Ghosh' });
		expect(lasts).toBe(750);
		expect(keys.set).toHaveBeenCalledBefore(queue.add);
		expect(data).toEqual({ kind: 'receipt', tableRows: 2, letters: html.length });
	});

	it('deletes the PDF once it is read, and gives it to the reader even where that fails', async () => {
		await new BullMqDocumentRenderer(redis).renderPdf(request);
		expect(keys.held.has(PDF_KEY)).toBe(false);
		keys.held.set(PDF_KEY, Buffer.of(1, 2, 3));
		keys.unlink.mockRejectedValueOnce(new Error('Connection is closed.'));
		await expect(new BullMqDocumentRenderer(redis).renderPdf(request)).resolves.toEqual(Uint8Array.of(1, 2, 3));
	});

	it('says that a document took too long when its PDF has ended before it was read', async () => {
		keys.held.clear();
		await expect(new BullMqDocumentRenderer(redis).renderPdf(request)).rejects.toMatchObject({
			name: 'DocumentRenderError',
			fault: 'document_too_slow',
			detail: `${PDF_KEY} had ended`,
		});
	});

	it('leaves it to the queue to report a Redis that is away', async () => {
		await new BullMqDocumentRenderer(redis).renderPdf(request);
		const [event, heard] = keys.on.mock.calls[0] ?? [];
		expect(event).toBe('error');
		expect(() => heard(new Error('connect ECONNREFUSED'))).not.toThrow();
	});

	it.each([
		['document_too_large', 'document_too_large'],
		['document_too_slow', 'document_too_slow'],
		// The worker that drew it is gone: BullMQ's own words.
		['job stalled more than allowable limit', 'document_too_large'],
	])(
		'gives a document the worker could not draw its name again (%s), and leaves the failed job for a day',
		async (said, fault) => {
			queue.waitUntilFinished.mockRejectedValueOnce(new Error(said));
			const refused = new BullMqDocumentRenderer(redis).renderPdf(request);
			await expect(refused).rejects.toBeInstanceOf(DocumentRenderError);
			await expect(refused).rejects.toMatchObject({ fault });
			expect(queue.remove).not.toHaveBeenCalled();
		},
	);

	it('takes a document out of the queue when its time is up, whether or not a worker holds it by now', async () => {
		const late = new Error(
			'Job wait render-pdf timed out before finishing, no finish notification arrived after 45000ms (id=7)',
		);
		for (const removed of [
			async () => undefined,
			async () => Promise.reject(new Error('locked by another worker')),
		]) {
			queue.remove.mockClear().mockImplementationOnce(removed);
			queue.waitUntilFinished.mockRejectedValueOnce(late);
			await expect(new BullMqDocumentRenderer(redis).renderPdf(request)).rejects.toMatchObject({
				name: 'DocumentRenderError',
				fault: 'document_too_slow',
			});
			expect(queue.remove).toHaveBeenCalledTimes(1);
		}
		expect(queue.waitUntilFinished).toHaveBeenCalledWith(expect.anything(), 45_000);
	});

	it('counts all papers of a file, and gives a file of many to the queue of the long ones', async () => {
		const renderer = new BullMqDocumentRenderer(redis);
		const more = (papers: number) =>
			Array.from({ length: papers }, () => ({ html: '<table><tr><td>1</td></tr></table>' }));
		await renderer.renderPdf({ ...request, more: more(2) });
		await renderer.renderPdf({ ...request, more: more(49) }).catch(() => undefined);
		expect(queue.opened.mock.calls.map(([name]) => name)).toEqual([DOCUMENT_QUEUE_NAME, LONG_DOCUMENT_QUEUE_NAME]);
		const rows = request.html.split('<tr').length - 1;
		expect(queue.add.mock.calls.map(([, data]) => data)).toMatchObject([
			{ tableRows: rows + 2 },
			{ tableRows: rows + 49 },
		]);
	});

	it('gives a paper that is drawn in parts to a queue of its own, and says for how long somebody waits', async () => {
		const renderer = new BullMqDocumentRenderer(redis, 750, 1_500);
		await renderer.renderPdf(longRequest);
		keys.held.set(PDF_KEY, Buffer.of(1, 2, 3));
		await renderer.renderPdf(request);
		expect(queue.opened.mock.calls.map(([name]) => name)).toEqual([LONG_DOCUMENT_QUEUE_NAME, DOCUMENT_QUEUE_NAME]);
		expect(queue.waitUntilFinished.mock.calls.map((call) => call.at(1))).toEqual([1_500, 750]);
		const jobId = queue.add.mock.calls[0]?.[2].jobId;
		expect(
			keys.set.mock.calls.map(([key, , , lasts]) => [String(key).replace(/:[0-9a-f-]{36}$/, ''), lasts]),
		).toEqual([
			['saha-textile-documents:page', 1_500],
			['saha-textile-documents:asked', 1_500],
			['saha-textile-documents:page', 750],
		]);
		expect(keys.held.has(`saha-textile-documents:asked:${jobId}`)).toBe(true);
		await renderer.close();
		expect(queue.close).toHaveBeenCalledTimes(2);
		expect(queue.eventsClose).toHaveBeenCalledTimes(2);
		// A paper drawn in parts waits as long as any other where nothing else is said, or as long as whoever asks says.
		await new BullMqDocumentRenderer(redis, 750).renderPdf(longRequest).catch(() => undefined);
		await new BullMqDocumentRenderer(redis, 750).renderPdf(longRequest, { waitsMs: 90 }).catch(() => undefined);
		expect(queue.waitUntilFinished.mock.calls.map((call) => call.at(1)).slice(2)).toEqual([750, 90]);
	});

	it('stops waiting when the person has gone, and tells the worker', async () => {
		const gone = new AbortController();
		queue.waitUntilFinished.mockReturnValueOnce(new Promise(() => undefined));
		const left = new BullMqDocumentRenderer(redis).renderPdf(longRequest, { gone: gone.signal });
		await vi.waitFor(() => expect(queue.waitUntilFinished).toHaveBeenCalled());
		const jobId = queue.add.mock.calls[0]?.[2].jobId;
		expect(keys.held.has(`saha-textile-documents:asked:${jobId}`)).toBe(true);
		keys.unlink.mockImplementationOnce(async (...names) => {
			for (const name of names) keys.held.delete(name);
			throw new Error('Connection is closed.');
		});
		gone.abort();
		await expect(left).rejects.toMatchObject({
			fault: 'document_too_slow',
			detail: 'nobody waits for it any more',
		});
		expect(keys.held.has(`saha-textile-documents:asked:${jobId}`)).toBe(false);
		expect(keys.held.has(`saha-textile-documents:page:${jobId}`)).toBe(false);
		expect(queue.remove).toHaveBeenCalledTimes(1);
		// One that had gone before the document was queued.
		queue.waitUntilFinished.mockReturnValueOnce(new Promise(() => undefined));
		await expect(
			new BullMqDocumentRenderer(redis).renderPdf(request, { gone: AbortSignal.abort() }),
		).rejects.toMatchObject({ fault: 'document_too_slow' });
	});

	it('hands any other failure on as it came', async () => {
		for (const other of [new Error('logo could not be read'), 'stopped']) {
			queue.waitUntilFinished.mockRejectedValueOnce(other);
			await expect(new BullMqDocumentRenderer(redis).renderPdf(request)).rejects.toBe(other);
		}
	});
});

type RenderJob = { kind: string; papers?: number };
type Draw = (job: { id: string; data: RenderJob }) => Promise<unknown>;
const drawing = () => queue.workerStarted.mock.calls.at(-1)?.[1] as Draw;

describe('startDocumentWorker', () => {
	it('draws the page that waits under its key, and puts the PDF under one that ends after two minutes', async () => {
		const renderPdf = vi.fn(async (_document: DocumentRenderRequest) => Uint8Array.of(9, 8, 7));
		startDocumentWorker(redis, { renderPdf });
		expect(queue.workerStarted).toHaveBeenCalledExactlyOnceWith(
			DOCUMENT_QUEUE_NAME,
			expect.any(Function),
			// A document that took its worker down is not given to the next one.
			expect.objectContaining({
				concurrency: 2,
				maxStalledCount: 0,
				connection: { ...redis, maxRetriesPerRequest: null },
			}),
		);
		keys.held.set('saha-textile-documents:page:a1', Buffer.from(JSON.stringify(waitingPage)));
		// Nothing but the key's name goes into the job, and so into the queue's list of events.
		await expect(drawing()({ id: 'a1', data: { kind } })).resolves.toEqual({
			key: 'saha-textile-documents:pdf:a1',
		});
		expect(renderPdf).toHaveBeenCalledExactlyOnceWith(request);
		expect(keys.held.has('saha-textile-documents:page:a1')).toBe(false);
		expect(keys.set).toHaveBeenCalledExactlyOnceWith(
			'saha-textile-documents:pdf:a1',
			Buffer.of(9, 8, 7),
			'PX',
			120_000,
		);
	});

	it('draws nothing for an API that has given up: the page has ended', async () => {
		const renderPdf = vi.fn(async (_document: DocumentRenderRequest) => Uint8Array.of(1));
		startDocumentWorker(redis, { renderPdf });
		await expect(drawing()({ id: 'a2', data: { kind } })).rejects.toMatchObject({ fault: 'document_too_slow' });
		expect(renderPdf).not.toHaveBeenCalled();
	});

	it('carries a page foot (page x of y, an e-invoice band) to the worker and back to the renderer', async () => {
		const footed = { ...request, footerHtml: '<div>Page <span class="pageNumber"></span></div>' };
		await new BullMqDocumentRenderer(redis).renderPdf(footed);
		const id = String(queue.add.mock.calls[0]?.[2].jobId);
		const renderPdf = vi.fn(async (_document: DocumentRenderRequest) => Uint8Array.of(1, 2, 3));
		startDocumentWorker(redis, { renderPdf });
		await drawing()({ id, data: { kind } });
		expect(renderPdf).toHaveBeenCalledExactlyOnceWith(footed);
	});

	it('carries several papers under a key that a worker who only knows of one never looks for', async () => {
		const several = { ...request, more: [{ html: '<p>Duplicate</p>' }, { html: '<p>Triplicate</p>' }] };
		await new BullMqDocumentRenderer(redis).renderPdf(several);
		const [, data, options] = queue.add.mock.calls[0] ?? [];
		const id = String(options?.jobId);
		// While a release is under way, a worker of the version before would print the first and leave the others out.
		expect(keys.held.has(`saha-textile-documents:page:${id}`)).toBe(false);
		expect(data).toMatchObject({ papers: 3 });
		const renderPdf = vi.fn(async (_document: DocumentRenderRequest) => Uint8Array.of(1, 2, 3));
		startDocumentWorker(redis, { renderPdf });
		await drawing()({ id, data: data as RenderJob });
		expect(renderPdf).toHaveBeenCalledExactlyOnceWith(several);
	});

	it('closes the connection for the keys with the worker', () => {
		startDocumentWorker(redis, { renderPdf: async () => Uint8Array.of(1) });
		const [event, closed] = queue.workerOnce.mock.calls[0] ?? [];
		expect(event).toBe('closed');
		expect(keys.disconnect).not.toHaveBeenCalled();
		closed();
		expect(keys.disconnect).toHaveBeenCalledTimes(1);
	});
});

describe('startLongDocumentWorker', () => {
	const ASKED = 'saha-textile-documents:asked:b1';
	beforeEach(() => {
		vi.useFakeTimers();
		keys.held.set('saha-textile-documents:page:b1', Buffer.from(JSON.stringify(waitingPage)));
		keys.held.set(ASKED, Buffer.from('1'));
	});
	afterEach(() => vi.useRealTimers());

	/** A long paper being drawn: who waits for it, as its renderer was told, and how it ends. */
	async function longPaper() {
		const asker = later<Required<DocumentAsker>>();
		const drawn = later<Uint8Array>();
		const renderPdf = vi.fn((_document: DocumentRenderRequest, who?: DocumentAsker) => {
			asker.resolve(who as Required<DocumentAsker>);
			return drawn.promise;
		});
		startLongDocumentWorker(redis, { renderPdf });
		const job = drawing()({ id: 'b1', data: { kind } });
		return { who: await asker.promise, drawn, job };
	}

	it('draws one paper after another, and knows how long somebody still waits for it', async () => {
		const { who, drawn, job } = await longPaper();
		expect(queue.workerStarted).toHaveBeenCalledExactlyOnceWith(
			LONG_DOCUMENT_QUEUE_NAME,
			expect.any(Function),
			expect.objectContaining({ concurrency: 1, maxStalledCount: 0 }),
		);
		expect(who.waitsMs).toBe(40_000);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(keys.exists).toHaveBeenCalledTimes(3);
		expect(who.gone.aborted).toBe(false);
		drawn.resolve(Uint8Array.of(7));
		await expect(job).resolves.toEqual({ key: 'saha-textile-documents:pdf:b1' });
		// Once it is drawn nobody looks any more.
		await vi.advanceTimersByTimeAsync(5_000);
		expect(keys.exists).toHaveBeenCalledTimes(3);
	});

	it('tells the renderer when nobody waits any more, and goes on where Redis gives no answer', async () => {
		const { who, drawn, job } = await longPaper();
		keys.exists.mockRejectedValueOnce(new Error('Connection is closed.'));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(who.gone.aborted).toBe(false);
		keys.held.delete(ASKED);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(who.gone.aborted).toBe(true);
		drawn.reject(new DocumentRenderError('document_too_slow', 'nobody waits for it any more'));
		await expect(job).rejects.toMatchObject({ fault: 'document_too_slow' });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(keys.exists).toHaveBeenCalledTimes(2);
	});

	it('looks no more when the paper is done while it looks', async () => {
		const { drawn, job } = await longPaper();
		const answer = later<number>();
		keys.exists.mockReturnValueOnce(answer.promise);
		await vi.advanceTimersByTimeAsync(1_000);
		drawn.resolve(Uint8Array.of(7));
		await job;
		answer.resolve(1);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(keys.exists).toHaveBeenCalledTimes(1);
	});

	it('has no time left for a paper whose asker went while it waited', async () => {
		keys.held.delete(ASKED);
		const { who } = await longPaper();
		expect(who.waitsMs).toBe(0);
	});
});

describe('clearOldDocuments', () => {
	it('lets go of events older than two minutes by the clock of Redis, then of finished jobs past their time', async () => {
		queue.clean.mockResolvedValueOnce(['1', '2']).mockResolvedValueOnce(['3']);
		await expect(clearOldDocuments(redis)).resolves.toEqual({ events: 7, jobs: 3 });
		expect(keys.xtrim).toHaveBeenCalledExactlyOnceWith(
			'bull:saha-textile-documents:events',
			'MINID',
			1_798_718_400_000 - 120_000,
		);
		// A full Redis takes nothing new, not even a queue's own settings, until the list is shorter.
		expect(keys.xtrim).toHaveBeenCalledBefore(queue.opened);
		expect(queue.clean.mock.calls).toEqual([
			[120_000, 0, 'completed'],
			[86_400_000, 0, 'failed'],
		]);
		expect(queue.close).toHaveBeenCalledTimes(1);
		expect(keys.disconnect).toHaveBeenCalledTimes(1);
	});

	it('closes its connections when Redis refuses', async () => {
		keys.xtrim.mockRejectedValueOnce(new Error('LOADING'));
		await expect(clearOldDocuments(redis)).rejects.toThrow('LOADING');
		expect(queue.opened).not.toHaveBeenCalled();
		expect(keys.disconnect).toHaveBeenCalledTimes(1);
	});
});
