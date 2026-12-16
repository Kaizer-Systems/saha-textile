import { z } from 'zod';

/**
 * The shop's critical CSS answers, shared by every shop copy through the API (droplet brief round 3, F-SHARED-CSS;
 * findings A-04 and A-05). Internal routes under `/internal/critical-css`, called by the shop's server over the
 * private network with its own bearer key (`SHOP_SERVER_TOKEN`); never by a browser.
 *
 * An answer is the CSS one page type's first paint needs, worked out by Beasties from up to
 * `CRITICAL_CSS_MAX_SAMPLES` sample page bodies of that type. A copy that meets a page with something the answer does
 * not cover sends the page as a sample; one copy at a time works the answer out again from every stored sample.
 */

/** The most samples one answer is worked out from; a page beyond them keeps its blocking stylesheets. */
export const CRITICAL_CSS_MAX_SAMPLES = 16;

/** An answer's id: the SHA-256 (hex) of the shop's cache key and the store's format version. */
export const CriticalCssAnswerId = z.string().regex(/^[0-9a-f]{64}$/);

/** Tag, class and attribute names a page draws (its shape); a page holds a few thousand. */
const Shape = z.array(z.string().min(1).max(512)).max(50_000);
const Css = z.string().max(4_000_000);
/** A sample page body, gzipped and base64-encoded by the shop; the API stores it as it came. */
const GzipBase64 = z
	.string()
	.min(1)
	.max(4_000_000)
	.regex(/^[A-Za-z0-9+/]+={0,2}$/);
/** The shop copy asking (`<host>:<pid>:<random>`), as the lease holder. */
const Holder = z.string().min(1).max(200);
const Token = z.string().min(1).max(100);

/** A stored answer: its CSS, the shape it covers, how many samples are stored, and whether it may still grow. */
export const CriticalCssAnswer = z.object({
	css: Css,
	shape: Shape,
	samples: z.number().int().min(0),
	/** No more samples are taken and the CSS covers them all: a page it does not cover keeps its stylesheets. */
	full: z.boolean(),
});
export type CriticalCssAnswer = z.infer<typeof CriticalCssAnswer>;

/** A page with something the answer does not cover, offered as a sample. */
export const CriticalCssSampleRequest = z.object({
	/** The shop's cache key, kept beside the answer for people reading the store. */
	key: z.string().min(1).max(8000),
	shape: Shape,
	body: GzipBase64,
	holder: Holder,
});
export type CriticalCssSampleRequest = z.infer<typeof CriticalCssSampleRequest>;

/** The work handed to the one copy holding the answer's lease: every stored sample, and the lease's token. */
export const CriticalCssRun = z.object({
	token: Token,
	/** How many samples the run is worked out from (the store's count when the lease was taken). */
	from: z.number().int().min(1).max(CRITICAL_CSS_MAX_SAMPLES),
	samples: z.array(GzipBase64).min(1).max(CRITICAL_CSS_MAX_SAMPLES),
});
export type CriticalCssRun = z.infer<typeof CriticalCssRun>;

export const CriticalCssSampleResult = z.object({
	/** Whether the sample was new to the store (false: its shape was already held, or the store is full). */
	added: z.boolean(),
	/** The work, when this copy took the answer's lease; null when nothing is left to do or another copy has it. */
	run: CriticalCssRun.nullable(),
});
export type CriticalCssSampleResult = z.infer<typeof CriticalCssSampleResult>;

/** A worked-out answer, sent back with the lease's token. */
export const CriticalCssResultRequest = z.object({
	token: Token,
	holder: Holder,
	css: Css,
	shape: Shape,
	from: z.number().int().min(1).max(CRITICAL_CSS_MAX_SAMPLES),
});
export type CriticalCssResultRequest = z.infer<typeof CriticalCssResultRequest>;

export const CriticalCssResultAnswer = z.object({
	/** False when the lease was lost meanwhile (another copy's answer wins) or a newer answer is already stored. */
	stored: z.boolean(),
	/** Samples came while it worked: the next run, under the same holder's new lease. */
	next: CriticalCssRun.nullable(),
});
export type CriticalCssResultAnswer = z.infer<typeof CriticalCssResultAnswer>;
