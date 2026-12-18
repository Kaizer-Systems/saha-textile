/** The shared critical CSS answers (F-SHARED-CSS) with the store and the plugin stood in for. */
import { CRITICAL_CSS_MAX_SAMPLES } from '@saha-textile/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_SAMPLES } from './critical-css';
import { LOOKUP_GAP_MS, STORE_DOWN_MS, SharedAnswers, type SharedHooks } from './critical-css-shared';
import { answerId, packBody } from './critical-css-store';

const KEY = 'product:en|/a.css|fixed';
const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`;
const sample = (body: string, parts: string[] = ['div']) => ({ body, shape: new Set(parts) });

const setup = (store: Partial<Record<'answer' | 'sample' | 'result', ReturnType<typeof vi.fn>>> = {}) => {
	let now = 1_000_000;
	const hooks = {
		run: vi.fn(async (_key: string, input: string) => `css(${input.length})`),
		answer: vi.fn(),
		alone: vi.fn(),
	} satisfies SharedHooks;
	const client = {
		answer: store.answer ?? vi.fn(async () => null),
		sample: store.sample ?? vi.fn(async () => ({ added: true, run: null })),
		result: store.result ?? vi.fn(async () => ({ stored: true, next: null })),
	};
	const shared = new SharedAnswers(client as never, hooks, 'copy-1', () => now);
	const settle = () => new Promise((done) => setTimeout(done, 0));
	return { shared, hooks, client, settle, tick: (ms: number) => (now += ms) };
};

afterEach(() => vi.restoreAllMocks());

describe('shared critical CSS answers', () => {
	it('count an answer full at the same number of samples as the API', () => {
		expect(MAX_SAMPLES).toBe(CRITICAL_CSS_MAX_SAMPLES);
	});

	it('uses a stored answer that covers the page, and asks nothing more', async () => {
		const answer = vi.fn(async () => ({ css: 'a{}', shape: ['div', '.x'], samples: 2, full: false }));
		const { shared, hooks, client, settle } = setup({ answer });
		shared.miss(KEY, page('<i class="x">'), { body: '<i>', shape: new Set(['div']) }, true);
		await settle();
		expect(answer).toHaveBeenCalledWith(answerId(KEY));
		expect(hooks.answer).toHaveBeenCalledWith(KEY, { css: 'a{}', shape: new Set(['div', '.x']), full: false });
		expect(client.sample).not.toHaveBeenCalled();
	});

	it('takes a full stored answer as it is, covering the page or not', async () => {
		const answer = vi.fn(async () => ({ css: 'a{}', shape: ['div'], samples: 16, full: true }));
		const { shared, hooks, client, settle } = setup({ answer });
		shared.miss(KEY, page('x'), { body: 'x', shape: new Set(['.new']) }, false);
		await settle();
		expect(hooks.answer).toHaveBeenCalledWith(KEY, { css: 'a{}', shape: new Set(['div']), full: true });
		expect(client.sample).not.toHaveBeenCalled();
	});

	it('sends a page the stored answer does not cover as a sample, and does the work it is handed, run after run', async () => {
		const answer = vi.fn(async () => ({ css: 'old{}', shape: ['div'], samples: 1, full: false }));
		const body = '<i class="a"></i>';
		const sampleCall = vi.fn(async () => ({
			added: true,
			run: { token: 't1', from: 1, samples: [packBody(body)] },
		}));
		const result = vi
			.fn()
			.mockResolvedValueOnce({
				stored: true,
				next: { token: 't2', from: 16, samples: [packBody(body), packBody('<b></b>')] },
			})
			.mockResolvedValueOnce({ stored: false, next: null });
		const { shared, hooks, settle } = setup({ answer, sample: sampleCall, result });
		const html = page(body);
		shared.miss(KEY, html, sample(body, ['.a']), true);
		await settle();
		await settle();
		expect(sampleCall).toHaveBeenCalledWith(answerId(KEY), {
			key: KEY,
			shape: ['.a'],
			body: packBody(body),
			holder: 'copy-1',
		});
		expect(hooks.run).toHaveBeenNthCalledWith(1, KEY, expect.stringContaining(body), true);
		expect(result).toHaveBeenNthCalledWith(1, answerId(KEY), {
			token: 't1',
			holder: 'copy-1',
			css: expect.stringMatching(/^css\(/),
			shape: expect.arrayContaining(['i', '.a', '@class']),
			from: 1,
		});
		// The first answer was kept; the second run (the store full by then) was refused, so it is not used.
		expect(hooks.answer).toHaveBeenCalledTimes(2);
		expect(hooks.answer).toHaveBeenLastCalledWith(KEY, {
			css: expect.stringMatching(/^css\(/),
			shape: expect.any(Set),
			full: false,
		});
		expect(result).toHaveBeenCalledTimes(2);
		expect(result.mock.calls[1]?.[1]).toMatchObject({ token: 't2', from: 16 });
	});

	it('asks once per page type at a time, and no more often than its gap', async () => {
		let release: (value: null) => void = () => undefined;
		const answer = vi.fn(() => new Promise<null>((done) => (release = done)));
		const { shared, settle, tick } = setup({ answer });
		shared.miss(KEY, page('a'), sample('a'), true);
		shared.miss(KEY, page('b'), sample('b'), true);
		expect(answer).toHaveBeenCalledOnce();
		release(null);
		await settle();
		shared.miss(KEY, page('c'), sample('c'), true);
		expect(answer).toHaveBeenCalledOnce();
		tick(LOOKUP_GAP_MS);
		shared.miss(KEY, page('d'), sample('d'), true);
		expect(answer).toHaveBeenCalledTimes(2);
	});

	it('works pages out on its own while the store does not answer, then asks it again', async () => {
		const answer = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue(null);
		const { shared, hooks, settle, tick } = setup({ answer });
		const first = sample('a');
		shared.miss(KEY, page('a'), first, true);
		await settle();
		expect(hooks.alone).toHaveBeenCalledWith(KEY, page('a'), first, true);
		shared.miss('other', page('b'), sample('b'), false);
		expect(hooks.alone).toHaveBeenCalledTimes(2);
		expect(answer).toHaveBeenCalledOnce();
		tick(STORE_DOWN_MS);
		shared.miss('other', page('b'), sample('b'), false);
		expect(answer).toHaveBeenCalledTimes(2);
	});
});
