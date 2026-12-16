import { CRITICAL_CSS_MAX_SAMPLES, type CriticalCssAnswer } from '@saha-textile/contracts';

import { covers, pageShape, samplesDocument } from './critical-css';
import { type CriticalCssStoreClient, answerId, packBody, unpackBody } from './critical-css-store';

/** One page's sample: its body for the document Beasties reads, and its shape. */
export interface SharedSample {
	body: string;
	shape: Set<string>;
}

/** An answer every page of its key may use. */
export interface SharedAnswer {
	css: string;
	shape: Set<string>;
	/** The store takes no more samples and the CSS covers them: an uncovered page keeps its stylesheets. */
	full: boolean;
}

/** What the shared answers need from the copy's plugin. */
export interface SharedHooks {
	/** Works the CSS out of a document in this copy's worker thread; '' when the worker failed. */
	run(key: string, input: string, visitor: boolean): Promise<string>;
	/** An answer for this key, from the store or worked out here. */
	answer(key: string, answer: SharedAnswer): void;
	/** The store did not answer: the copy works this page out on its own, as without a store. */
	alone(key: string, html: string, sample: SharedSample, visitor: boolean): void;
}

/** After a page asked the store about its key, the next page of that key asks again no sooner than this. */
export const LOOKUP_GAP_MS = 10_000;
/** After the store failed to answer, the copy works pages out on its own for this long. */
export const STORE_DOWN_MS = 60_000;

const shapeOf = (answer: CriticalCssAnswer): Set<string> => new Set(answer.shape);

/**
 * Critical CSS answers shared by every shop copy through the API (droplet brief round 3, F-SHARED-CSS; A-04, A-05).
 * A page its copy's answer does not cover asks the store: a stored answer that covers it serves every later page at
 * once; otherwise the page goes to the store as a sample, and the copy that holds the answer's lease works it out
 * again from every stored sample in its own worker (at the lowest priority) and stores it for every copy. A copy whose
 * lease another copy holds simply asks again on a later page. So a new copy, or a copy after a release, uses the
 * stored answers from its first pages, and each answer is worked out once, not once per copy.
 */
export class SharedAnswers {
	private readonly asking = new Set<string>();
	private readonly nextAsk = new Map<string, number>();
	private downUntil = 0;

	constructor(
		private readonly store: Pick<CriticalCssStoreClient, 'answer' | 'sample' | 'result'>,
		private readonly hooks: SharedHooks,
		private readonly holder: string,
		private readonly now: () => number = Date.now,
	) {}

	/** A page with something its copy's answer does not cover. */
	miss(key: string, html: string, sample: SharedSample, visitor: boolean): void {
		const now = this.now();
		if (now < this.downUntil) {
			this.hooks.alone(key, html, sample, visitor);
			return;
		}
		if (this.asking.has(key) || now < (this.nextAsk.get(key) ?? 0)) return;
		this.asking.add(key);
		void this.ask(key, html, sample, visitor)
			.catch(() => {
				this.downUntil = this.now() + STORE_DOWN_MS;
				this.hooks.alone(key, html, sample, visitor);
			})
			.finally(() => {
				this.asking.delete(key);
				this.nextAsk.set(key, this.now() + LOOKUP_GAP_MS);
			});
	}

	private async ask(key: string, html: string, sample: SharedSample, visitor: boolean): Promise<void> {
		const id = answerId(key);
		const stored = await this.store.answer(id);
		if (stored) {
			this.hooks.answer(key, { css: stored.css, shape: shapeOf(stored), full: stored.full });
			if (stored.full || covers(shapeOf(stored), sample.shape)) return;
		}
		const offered = await this.store.sample(id, {
			key,
			shape: [...sample.shape],
			body: packBody(sample.body),
			holder: this.holder,
		});
		let run = offered.run;
		while (run) {
			const bodies = run.samples.map(unpackBody);
			const css = await this.hooks.run(key, samplesDocument(html, bodies), visitor);
			const shape = new Set<string>();
			for (const body of bodies) for (const part of pageShape(body)) shape.add(part);
			const saved = await this.store.result(id, {
				token: run.token,
				holder: this.holder,
				css,
				shape: [...shape],
				from: run.from,
			});
			if (saved.stored) this.hooks.answer(key, { css, shape, full: run.from >= CRITICAL_CSS_MAX_SAMPLES });
			run = saved.next;
		}
	}
}
