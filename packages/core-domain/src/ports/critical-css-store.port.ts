/**
 * The shop's critical CSS answers, shared by every shop copy (droplet brief round 3, F-SHARED-CSS): one record per
 * answer, holding the CSS, the shape it covers, and the sample page bodies it is worked out from. The work of
 * working an answer out is claimed with a job lease per answer; this store only keeps what was worked out.
 */

/** One answer as stored. */
export interface CriticalCssRecord {
	/** SHA-256 (hex) of the shop's cache key and the store's format version. */
	readonly id: string;
	/** The shop's cache key, for people reading the store. */
	readonly key: string;
	/** The worked-out CSS; '' until a first run stored one. */
	readonly css: string;
	/** The shape (tag, class and attribute names) of the samples the CSS was worked out from. */
	readonly answerShape: readonly string[];
	/** How many of the stored samples the CSS was worked out from. */
	readonly cssSamples: number;
	/** The sample page bodies, as the shop sent them (gzipped), oldest first. */
	readonly samples: readonly Uint8Array[];
	/** The shape of every stored sample together. */
	readonly allShape: readonly string[];
}

export interface CriticalCssSampleInput {
	readonly id: string;
	readonly key: string;
	readonly shape: readonly string[];
	readonly body: Uint8Array;
	/** The store takes no sample beyond this many. */
	readonly maxSamples: number;
}

/** What the store holds after a sample was offered. */
export interface CriticalCssSampleOutcome {
	/** False when the sample's shape was already held, or the store is full. */
	readonly added: boolean;
	readonly samples: number;
	readonly cssSamples: number;
}

export interface CriticalCssAnswerInput {
	readonly id: string;
	readonly css: string;
	readonly shape: readonly string[];
	/** How many samples it was worked out from; an answer from fewer samples than the stored one is not kept. */
	readonly from: number;
}

export interface CriticalCssStorePort {
	read(id: string): Promise<CriticalCssRecord | null>;
	/** Adds the sample when its shape is new to the record and the record has room; makes the record if needed. */
	addSample(input: CriticalCssSampleInput): Promise<CriticalCssSampleOutcome>;
	/** Keeps the answer unless one from as many samples or more is already stored. True when kept. */
	saveAnswer(input: CriticalCssAnswerInput): Promise<boolean>;
}
