import { z } from 'zod';

import { IsoDateTime } from './common';

/**
 * The API sandbox (portal brief A5, sandbox brief S1–S7, owner-approved 2 Dec 2026): a separate copy
 * of the API on demo data that the portal's API reference sends to. These shapes exist only on a
 * server started with SANDBOX_MODE; the live and staging APIs have none of these routes.
 */

/** Who the portal's sandbox bar signs you in as, with one click and no password (S2). */
export const SandboxRole = z.enum(['administrator', 'store-manager', 'accountant', 'customer', 'signed-out']);
export type SandboxRole = z.infer<typeof SandboxRole>;

export const SandboxSignInRequest = z.object({ role: SandboxRole });
export type SandboxSignInRequest = z.infer<typeof SandboxSignInRequest>;

/** The demo person now signed in, and the CSRF token their writes echo in `x-csrf-token`. */
export const SandboxSignInResponse = z.object({
	role: SandboxRole,
	/** Whose cookies were set: the admin's, the shop's, or none (signed out). */
	audience: z.enum(['admin', 'storefront']).nullable(),
	name: z.string().nullable(),
	email: z.string().nullable(),
	csrfToken: z.string().nullable(),
});
export type SandboxSignInResponse = z.infer<typeof SandboxSignInResponse>;

/** What would have gone out (S4): a message, a courier booking, an e-invoice or e-way bill, or mail. */
export const SandboxOutboxKind = z.enum(['sms', 'email', 'whatsapp', 'courier', 'eInvoice', 'eWayBill', 'mail']);
export type SandboxOutboxKind = z.infer<typeof SandboxOutboxKind>;

export const SandboxOutboxEntry = z.object({
	id: z.string(),
	kind: SandboxOutboxKind,
	/** Who it would have gone to, partly hidden (`ra•••@example.test`), or the service (IRP, courier). */
	to: z.string(),
	/** The template, document or booking, in a few words. */
	subject: z.string(),
	/** What it would have said: the template's values, or the document the service would have received. */
	details: z.record(z.string(), z.unknown()),
	createdAt: IsoDateTime,
});
export type SandboxOutboxEntry = z.infer<typeof SandboxOutboxEntry>;

/** "Would have sent", newest first, until the next reset. */
export const SandboxOutboxResponse = z.object({
	entries: z.array(SandboxOutboxEntry),
	total: z.number().int().nonnegative(),
});
export type SandboxOutboxResponse = z.infer<typeof SandboxOutboxResponse>;

/** The bar's line: when the demo data was last put back and when it next will be (S3). */
export const SandboxStatusResponse = z.object({
	mode: z.literal('sandbox'),
	roles: z.array(SandboxRole),
	lastResetAt: IsoDateTime.nullable(),
	nextResetAt: IsoDateTime,
	outboxTotal: z.number().int().nonnegative(),
});
export type SandboxStatusResponse = z.infer<typeof SandboxStatusResponse>;

/** Reset now: the saved demo copy is back, every session ended and the outbox emptied. */
export const SandboxResetResponse = z.object({
	resetAt: IsoDateTime,
	collections: z.number().int().nonnegative(),
	documents: z.number().int().nonnegative(),
});
export type SandboxResetResponse = z.infer<typeof SandboxResetResponse>;

/**
 * The saved demo copy a reset puts back (SANDBOX_SNAPSHOT_FILE): every collection's documents in
 * canonical Extended JSON, written by `pnpm --filter @saha-textile/api sandbox:snapshot`.
 */
export const SandboxSnapshotFile = z.object({
	database: z.string().min(1),
	takenAt: IsoDateTime,
	collections: z.record(z.string(), z.array(z.unknown())),
});
export type SandboxSnapshotFile = z.infer<typeof SandboxSnapshotFile>;
