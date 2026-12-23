/**
 * Server safeguards (round 7 December brief, part A; owner decisions Q1 A, Q2 A) and linking an agent while the console
 * runs on its server (Q10 A). On the console's server, every action that changes servers, DNS, Cloudflare or a secret
 * is confirmed in two steps: the page first asks what the exact request changes (Now / After, what it means), and the
 * API answers with a one-time confirm token that it accepts only 5 seconds later, for that request alone.
 */
import { z } from 'zod';

import { agentNameSchema } from './agent.js';

/** How long the API makes a cloud change wait after showing what it changes, before it can be confirmed. */
export const CLOUD_WAIT_MS = 5_000;
/** The header that carries a cloud change's confirm token. */
export const CLOUD_CONFIRM_HEADER = 'x-console-confirm';

/** The request a dialog is about to send, without its PIN (and without a name typed to confirm). */
export const cloudRequestSchema = z.object({
	method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
	path: z.string().regex(/^\/api\/[A-Za-z0-9._~%/-]{1,400}$/),
	body: z.record(z.string(), z.unknown()).default({}),
});
export type CloudRequest = z.input<typeof cloudRequestSchema>;

/** One cell of the Now / After table: words, or a chip in one of the kit's tones. */
export const cloudCellSchema = z.object({
	text: z.string(),
	chip: z.enum(['a', 'c', 'g', 'm', 'r', 'v']).nullable().default(null),
});
export type CloudCell = z.infer<typeof cloudCellSchema>;

export const cloudChangeRowSchema = z.object({ label: z.string(), now: cloudCellSchema, after: cloudCellSchema });
export type CloudChangeRow = z.infer<typeof cloudChangeRowSchema>;

/** What the API answers before a cloud change: nothing to wait for (on the Mac), or what changes and its token. */
export const cloudChangePreviewSchema = z.discriminatedUnion('applies', [
	z.object({ applies: z.literal(false) }),
	z.object({
		applies: z.literal(true),
		token: z.string().regex(/^[a-f0-9]{64}$/),
		/** How long, from this answer, until the token is taken. */
		waitMs: z.number().int().nonnegative(),
		rows: z.array(cloudChangeRowSchema),
		where: z.string(),
		means: z.string(),
		askedFrom: z.string(),
		/** The dialog's own title where the change names its target better ("Save record · ftp.sahatextile.com"). */
		title: z.string().nullable().default(null),
		/**
		 * Shorter rows for a phone's sheet, where the change has them (droplet brief Part 6: "this copy · in → out"), so
		 * the table fits the sheet's width; null draws `rows` there too.
		 */
		phoneRows: z.array(cloudChangeRowSchema).nullable().default(null),
	}),
]);
export type CloudChangePreview = z.infer<typeof cloudChangePreviewSchema>;

/**
 * Owner msg 66: on the console's server a project setting (key links, vendor slots, repositories, environments,
 * domains) decides where a later confirmed change lands, so its request carries the device check: the PIN, or the
 * one-time code a passkey check gave.
 */
export const settingCheckSchema = z.object({ pin: z.string().min(6).max(200) });

/* ----- Q10 A: an agent's key made on the Mac, its public half pinned on the console's server ----- */

/** An Ed25519 public key as the agents send it: SPKI DER in base64 (44 bytes). */
const publicKey = z.string().regex(/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/);
const offerId = z.string().regex(/^[a-f0-9]{48}$/);

/** The Mac offers a key's public half to the console on its server (with the Mac's Fleet service token). */
/** A project's or repository's id, as the console's settings name them. */
const idPart = z.string().regex(/^[a-z0-9-]{1,80}$/);

export const pinOfferNewSchema = z.object({
	/**
	 * The project and repository the Mac links it from (review R5 F4): the server refuses an environment not in that
	 * repository, and pins only from that repository's own page.
	 */
	projectId: idPart,
	repositoryId: idPart,
	environment: agentNameSchema,
	server: agentNameSchema,
	publicKey,
	/** The device that made it, as the Mac names itself ("MacBook Pro"): said by the Mac, not proven. */
	madeOn: z.string().min(1).max(80),
	/** Where its private half was saved (`/servers/<server>/AGENT_KEY`): said by the Mac, not proven. */
	savedIn: z.string().min(1).max(200),
});
export type PinOfferNew = z.infer<typeof pinOfferNewSchema>;

export const pinOfferMadeSchema = z.object({ id: offerId, fingerprint: z.string(), expiresAt: z.string() });
export type PinOfferMade = z.infer<typeof pinOfferMadeSchema>;

export const pinOfferStateNameSchema = z.enum(['waiting', 'pinned', 'refused', 'gone']);
export type PinOfferStateName = z.infer<typeof pinOfferStateNameSchema>;
export const pinOfferStateSchema = z.object({ state: pinOfferStateNameSchema });

/** What "Pin this agent's key" shows: never the private half, and the public half only as its fingerprint. */
export const pinOfferSchema = z.object({
	id: offerId,
	projectId: z.string(),
	repositoryId: z.string(),
	environment: z.string(),
	server: z.string(),
	fingerprint: z.string(),
	madeOn: z.string(),
	madeAt: z.string(),
	savedIn: z.string(),
	state: pinOfferStateNameSchema,
	expiresAt: z.string(),
	/** The agent this server already has, whose key pinning replaces (it stops working at once); none when new. */
	replaces: z.object({ enrolledAt: z.string(), lastAt: z.string().nullable() }).nullable(),
});
export type PinOffer = z.infer<typeof pinOfferSchema>;

/** Pinning or refusing an offer: refusing needs no device check. */
export const pinOfferAnswerSchema = z.object({
	pin: z.string().min(6).max(200),
	/** The page it is pinned from: an offer made for another repository is refused (review R5 F4). */
	projectId: idPart,
	repositoryId: idPart,
});

/** The Mac's answer to Link a server while it reads Fleet from the server: where the owner pins the key. */
export const serverLinkSchema = z.object({
	environment: z.string(),
	server: z.string(),
	savedIn: z.string(),
	fingerprint: z.string(),
	offer: offerId,
	/** The server console's own address, the offer's id in the fragment only (never sent to a server). */
	url: z.string().url(),
	/** The server console's host, for the dialog's words. */
	host: z.string(),
});
export type ServerLink = z.infer<typeof serverLinkSchema>;
