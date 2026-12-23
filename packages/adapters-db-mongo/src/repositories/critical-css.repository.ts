import type {
	CriticalCssAnswerInput,
	CriticalCssRecord,
	CriticalCssSampleInput,
	CriticalCssSampleOutcome,
	CriticalCssStorePort,
} from '@saha-textile/core-domain';

import { CriticalCssModel, type CriticalCssDoc } from '../models/critical-css.model';

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number } | null)?.code === 11000;

/** How often a sample is tried again when another copy changed the row in between. */
const SAMPLE_TRIES = 5;

/** A stored sample's bytes: a lean read gives BSON `Binary` (its bytes in `buffer`), a document gives a Buffer. */
const bytesOf = (sample: Uint8Array | { buffer: Uint8Array }): Uint8Array =>
	new Uint8Array(sample instanceof Uint8Array ? sample : sample.buffer);

const toRecord = (row: CriticalCssDoc): CriticalCssRecord => ({
	id: row._id,
	key: row.key,
	css: row.css ?? '',
	answerShape: row.answerShape ?? [],
	cssSamples: row.cssSamples ?? 0,
	samples: (row.samples ?? []).map(bytesOf),
	allShape: row.allShape ?? [],
});

/**
 * Critical CSS answers in `criticalCssAnswers`. A sample is added with a version-checked write, so two shop copies
 * adding at once both land or one sees it already held; an answer is kept only when it comes from more samples than
 * the stored one, so a slow run never replaces a newer answer.
 */
export class MongoCriticalCssStore implements CriticalCssStorePort {
	async read(id: string): Promise<CriticalCssRecord | null> {
		const row = await CriticalCssModel.findById(id).lean<CriticalCssDoc>().exec();
		return row ? toRecord(row) : null;
	}

	async addSample(input: CriticalCssSampleInput): Promise<CriticalCssSampleOutcome> {
		let row: CriticalCssDoc | null = null;
		for (let attempt = 0; attempt < SAMPLE_TRIES; attempt += 1) {
			row = await CriticalCssModel.findById(input.id).lean<CriticalCssDoc>().exec();
			const outcome = row ? await this.addTo(row, input) : await this.create(input);
			if (outcome) return outcome;
		}
		return this.counts(row, false);
	}

	async saveAnswer(input: CriticalCssAnswerInput): Promise<boolean> {
		const written = await CriticalCssModel.updateOne(
			{ _id: input.id, cssSamples: { $lt: input.from } },
			{ $set: { css: input.css, answerShape: [...input.shape], cssSamples: input.from, updatedAt: new Date() } },
		).exec();
		return written.matchedCount > 0;
	}

	/** Null: another copy changed the row first, so it is read again. */
	private async addTo(row: CriticalCssDoc, input: CriticalCssSampleInput): Promise<CriticalCssSampleOutcome | null> {
		const held = new Set(row.allShape ?? []);
		const isNew = input.shape.some((part) => !held.has(part));
		if (!isNew || (row.samples ?? []).length >= input.maxSamples) return this.counts(row, false);
		for (const part of input.shape) held.add(part);
		const written = await CriticalCssModel.updateOne(
			{ _id: input.id, version: row.version },
			{
				$push: { samples: Buffer.from(input.body) },
				$set: { allShape: [...held], key: input.key, updatedAt: new Date() },
				$inc: { version: 1 },
			},
		).exec();
		if (written.matchedCount === 0) return null;
		return { added: true, samples: (row.samples ?? []).length + 1, cssSamples: row.cssSamples ?? 0 };
	}

	/** Null: another copy made the row first, so it is read again. */
	private async create(input: CriticalCssSampleInput): Promise<CriticalCssSampleOutcome | null> {
		try {
			await CriticalCssModel.create({
				_id: input.id,
				key: input.key,
				samples: [Buffer.from(input.body)],
				allShape: [...new Set(input.shape)],
				version: 1,
				updatedAt: new Date(),
			});
			return { added: true, samples: 1, cssSamples: 0 };
		} catch (error) {
			if (isDuplicateKey(error)) return null;
			throw error;
		}
	}

	private counts(row: CriticalCssDoc | null, added: boolean): CriticalCssSampleOutcome {
		return { added, samples: (row?.samples ?? []).length, cssSamples: row?.cssSamples ?? 0 };
	}
}
