/**
 * The R2 pictures of the round of 7 December (G-14, G-16, G-17, G-24): what the console API reads for DigitalOcean ›
 * Spaces (each bucket's size), DigitalOcean › Monitoring (each alert policy's last 60 checks), Cloudflare › Security
 * (its security events and their countries) and Governance › Costs (DigitalOcean's bill by service and by month).
 * Every figure is read from the vendor; a figure the vendor does not give is null.
 */
import { z } from 'zod';

import { vendorAnswer } from './projects.js';

/* ----- DigitalOcean › Spaces (G-14) ----- */

/** What the Spaces subscription includes: 250 GiB for its $5 a month. */
export const SPACES_PLAN_BYTES = 250 * 1024 ** 3;

/** One bucket's size, summed from its object list (S3 has no size call). */
export const bucketUsageSchema = z.object({
	name: z.string(),
	region: z.string(),
	/** A CDN endpoint serves it. */
	cdn: z.boolean(),
	/** Bytes it holds; null when its list could not be read. */
	bytes: z.number().nullable(),
	objects: z.number().int().nullable(),
	/** The list stopped at the console's cap, so it holds at least this much. */
	partial: z.boolean(),
	/** Why its size could not be read ('' when it was). */
	error: z.string(),
});
export type BucketUsage = z.infer<typeof bucketUsageSchema>;
export const spacesUsageSchema = z.object({ buckets: z.array(bucketUsageSchema) });
export type SpacesUsage = z.infer<typeof spacesUsageSchema>;
export const spacesUsageAnswerSchema = vendorAnswer(spacesUsageSchema);

/* ----- DigitalOcean › Monitoring (G-16) ----- */

/** One check of a policy: under its threshold, near it (within a tenth), over it, or nothing measured. */
export const policyBeatSchema = z.enum(['ok', 'slow', 'failed', 'none']);
export const policyRowSchema = z.object({
	uuid: z.string(),
	description: z.string(),
	/** "CPU > 80% for 5m". */
	rule: z.string(),
	/** The droplets it watches ("saha-textile-staging", "tag production", "all droplets"). */
	on: z.string(),
	/** Who is told ("email", "email + Slack"), or ''. */
	tell: z.string(),
	enabled: z.boolean(),
	/** Its last 60 windows, oldest first; all `none` when the console cannot measure its metric. */
	beats: z.array(policyBeatSchema).max(60),
	/** Why it shows no checks ('' when it does). */
	note: z.string(),
});
export type PolicyRow = z.infer<typeof policyRowSchema>;
export const policiesViewSchema = z.object({ policies: z.array(policyRowSchema) });
export type PoliciesView = z.infer<typeof policiesViewSchema>;
export const policiesAnswerSchema = vendorAnswer(policiesViewSchema);

/* ----- Cloudflare › Security (G-17) ----- */

/** The most events the console asks Cloudflare for at once: a list this long was cut there (review R7 L7). */
export const SECURITY_EVENTS_CAP = 1000;

/** One security event at the edge (Cloudflare's firewall events). Shown in the console only, never kept. */
export const securityEventSchema = z.object({
	at: z.string(),
	/** Two-letter country of the client. */
	country: z.string(),
	/** block, challenge, managed_challenge, js_challenge, log, skip, allow … */
	action: z.string(),
	ip: z.string(),
	method: z.string(),
	path: z.string(),
	/** firewallManaged, firewallCustom, ratelimit, … */
	source: z.string(),
	/** The rule's description, '' when Cloudflare gives none. */
	rule: z.string(),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;
export const securityEventsSchema = z.object({
	zone: z.string(),
	/** Cloudflare's threats count over the last 24 hours (its analytics), null when it gave none. */
	threats: z.number().nullable(),
	/** The last 24 hours' events, newest first (Cloudflare keeps a day of them on the Free plan). */
	events: z.array(securityEventSchema).max(SECURITY_EVENTS_CAP),
});
export type SecurityEvents = z.infer<typeof securityEventsSchema>;
export const securityEventsAnswerSchema = vendorAnswer(securityEventsSchema);

/* ----- Governance › Costs and quotas (G-24) ----- */

export const billMonthSchema = z.object({
	/** "2026-12". */
	period: z.string(),
	/** In US dollars. */
	amount: z.number(),
});
export const billingViewSchema = z.object({
	/** This month so far (DigitalOcean's invoice preview), null when it has none yet. */
	month: billMonthSchema.nullable(),
	/** This month by service (the preview's product charges), largest first. */
	parts: z.array(z.object({ name: z.string(), amount: z.number() })),
	/** The months before, oldest first (the last 12 invoices). */
	months: z.array(billMonthSchema),
});
export type BillingView = z.infer<typeof billingViewSchema>;
export const billingAnswerSchema = vendorAnswer(billingViewSchema);
