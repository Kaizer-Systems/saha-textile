import { Inject, Injectable } from '@nestjs/common';
import {
	CRITICAL_CSS_MAX_SAMPLES,
	type CriticalCssAnswer,
	type CriticalCssResultAnswer,
	type CriticalCssResultRequest,
	type CriticalCssRun,
	type CriticalCssSampleRequest,
	type CriticalCssSampleResult,
} from '@saha-textile/contracts';
import type { CriticalCssStorePort, JobLeasePort } from '@saha-textile/core-domain';

import { JOB_LEASES } from '../infra/cluster/cluster-tokens';
import { CRITICAL_CSS_STORE } from './critical-css.tokens';

/**
 * How long a shop copy may work an answer out before another copy may take it over. A run with sixteen samples took
 * about 35 s on a laptop and runs at the lowest priority on a busy server, so this is generous; a copy that stops
 * simply lets it lapse, and its late answer is then refused.
 */
export const CRITICAL_CSS_LEASE_MS = 10 * 60_000;

/** The lease that lets one shop copy at a time work an answer out (`jobLeases`). */
export const criticalCssLeaseName = (id: string): string => `critical-css:${id}`;

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/**
 * The shop's critical CSS answers, shared by every shop copy (droplet brief round 3, F-SHARED-CSS; A-04, A-05). A copy
 * uses a stored answer at once; a copy that meets something new sends the page as a sample, and only the copy holding
 * the answer's lease works it out again, from every stored sample, in its own worker thread. The Page Builder's warm
 * after a switch reaches one copy per language, and its answers then serve every copy.
 */
@Injectable()
export class CriticalCssService {
	constructor(
		@Inject(CRITICAL_CSS_STORE) private readonly store: CriticalCssStorePort,
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
	) {}

	async answer(id: string): Promise<CriticalCssAnswer | null> {
		const record = await this.store.read(id);
		if (!record) return null;
		const samples = record.samples.length;
		return {
			css: record.css,
			shape: [...record.answerShape],
			samples,
			full: samples >= CRITICAL_CSS_MAX_SAMPLES && record.cssSamples >= samples,
		};
	}

	/** Keeps the page as a sample when it is new, and hands this copy the work when nobody else is doing it. */
	async addSample(id: string, request: CriticalCssSampleRequest): Promise<CriticalCssSampleResult> {
		const outcome = await this.store.addSample({
			id,
			key: request.key,
			shape: request.shape,
			body: Buffer.from(request.body, 'base64'),
			maxSamples: CRITICAL_CSS_MAX_SAMPLES,
		});
		const behind = outcome.samples > outcome.cssSamples;
		return { added: outcome.added, run: behind ? await this.claim(id, request.holder) : null };
	}

	/**
	 * Keeps a worked-out answer while its lease still carries the run's token, gives the lease back, and hands the next
	 * run straight away when samples came meanwhile. An empty answer (the worker failed) is never kept or run again at
	 * once; the next sample starts a new run.
	 */
	async saveResult(id: string, request: CriticalCssResultRequest): Promise<CriticalCssResultAnswer> {
		const lease = await this.leases.read(criticalCssLeaseName(id));
		if (!lease || lease.token !== request.token) return { stored: false, next: null };
		const stored = request.css
			? await this.store.saveAnswer({ id, css: request.css, shape: request.shape, from: request.from })
			: false;
		await this.leases.release(lease);
		if (!request.css) return { stored, next: null };
		return { stored, next: await this.claim(id, request.holder) };
	}

	/** Takes the answer's lease and hands over every stored sample; null when another copy holds it or nothing is left. */
	private async claim(id: string, holder: string): Promise<CriticalCssRun | null> {
		const lease = await this.leases.acquire(criticalCssLeaseName(id), holder, CRITICAL_CSS_LEASE_MS);
		if (!lease) return null;
		const record = await this.store.read(id);
		if (!record || record.samples.length <= record.cssSamples) {
			await this.leases.release(lease);
			return null;
		}
		return { token: lease.token, from: record.samples.length, samples: record.samples.map(base64) };
	}
}
