/**
 * Devices, passkeys and push alerts (Servers Anywhere brief D4, D5, D2.8). Each device signs in with its own passkey
 * (Face ID, Touch ID, Windows Hello, a fingerprint or the screen lock), or with its person's PIN where it has nothing
 * better, and may receive push alerts. The console keeps each passkey's public half only.
 */
import { z } from 'zod';

import { accountIdSchema, unlockAnswerSchema } from './accounts.js';
import { deviceCheckSchema } from './device-check.js';

/** Unpadded base64url, as WebAuthn and Web Push carry binary values in JSON. */
export const base64urlSchema = z.string().regex(/^[A-Za-z0-9_-]*$/, 'base64url');

/** A device's own id: random, made by the console when the device is added. */
export const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'a device id');
export type DeviceId = z.infer<typeof deviceIdSchema>;

/** What kind of device it is, read from the browser when it is added; it picks the words for its sign-in. */
export const devicePlatformSchema = z.enum(['iphone', 'ipad', 'mac', 'windows', 'android', 'linux', 'other']);
export type DevicePlatform = z.infer<typeof devicePlatformSchema>;

/** Which alerts a device receives: everything, critical only, or none. */
export const pushModeSchema = z.enum(['all', 'critical', 'none']);
export type PushMode = z.infer<typeof pushModeSchema>;

/** A device's name and the way it proves it is you, as the Devices and alerts table words them. */
const deviceNameSchema = z.string().trim().min(1).max(80);
const proofWordsSchema = z.string().trim().min(1).max(80);

/** One row of Settings › Devices and alerts (D2.8). */
export const deviceSchema = z.object({
	id: deviceIdSchema,
	name: deviceNameSchema,
	/** "Face ID · passkey", "Console PIN (no fingerprint offered to websites)" … */
	proof: proofWordsSchema,
	platform: devicePlatformSchema,
	/** It signs in and approves changes with its own passkey; false for a device that uses the console PIN. */
	passkey: z.boolean(),
	/** Push is on when the device has given the console its push address; `mode` filters what it receives. */
	push: z.object({ on: z.boolean(), mode: pushModeSchema }),
	createdAt: z.string(),
	lastUsedAt: z.string().nullable(),
	/** What it last did, such as "acknowledged A-1042"; null when it only signed in. */
	lastWhat: z.string().nullable(),
	/** This row is the device asking. */
	current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

/** Quiet hours, in the owner's time zone: warnings and info wait until they end; critical always comes through. */
export const quietHoursSchema = z.object({
	from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
	to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
	timeZone: z.string().min(1).max(64),
});
export type QuietHours = z.infer<typeof quietHoursSchema>;

/** GET /api/devices: every device, and how push is set up. */
export const devicesViewSchema = z.object({
	devices: z.array(deviceSchema),
	push: z.object({
		/** The console has its push key pair (Infisical /tools); without it no device can turn push on. */
		available: z.boolean(),
		/** The key pair's public half (the browser's `applicationServerKey`), or null when there is none. */
		publicKey: base64urlSchema.nullable(),
		quiet: quietHoursSchema,
		/** Lock-screen wording names servers and containers; off by default (generic wording). */
		showNames: z.boolean(),
		/**
		 * What gets pushed (D2.8): critical, warning and info, each with its kinds' words, from the API's one list of
		 * push kinds, which the push service takes each notification's level from too.
		 */
		pushed: z
			.array(z.object({ level: z.enum(['critical', 'warning', 'info']), items: z.array(z.string()) }))
			.default([]),
	}),
});
export type DevicesView = z.infer<typeof devicesViewSchema>;

/* ----- WebAuthn, as JSON (the browser's binary fields in base64url) ----- */

const credentialDescriptorSchema = z.object({
	type: z.literal('public-key'),
	id: base64urlSchema,
	transports: z.array(z.string().max(32)).max(8).optional(),
});

/** What the browser's `navigator.credentials.create()` needs to make a passkey for this console. */
export const passkeyCreationOptionsSchema = z.object({
	challenge: base64urlSchema,
	rp: z.object({ id: z.string(), name: z.string() }),
	user: z.object({ id: base64urlSchema, name: z.string(), displayName: z.string() }),
	pubKeyCredParams: z.array(z.object({ type: z.literal('public-key'), alg: z.number().int() })),
	timeout: z.number().int().positive(),
	excludeCredentials: z.array(credentialDescriptorSchema),
	authenticatorSelection: z.object({
		residentKey: z.enum(['required', 'preferred', 'discouraged']),
		userVerification: z.literal('required'),
	}),
	attestation: z.literal('none'),
});
export type PasskeyCreationOptions = z.infer<typeof passkeyCreationOptionsSchema>;

/** What the browser's `navigator.credentials.get()` needs to sign in or approve a change. */
export const passkeyRequestOptionsSchema = z.object({
	challenge: base64urlSchema,
	rpId: z.string(),
	timeout: z.number().int().positive(),
	userVerification: z.literal('required'),
	allowCredentials: z.array(credentialDescriptorSchema),
});
export type PasskeyRequestOptions = z.infer<typeof passkeyRequestOptionsSchema>;

/** A new passkey, as the browser hands it back. */
export const passkeyRegistrationSchema = z.object({
	id: base64urlSchema.min(1).max(1400),
	rawId: base64urlSchema.min(1).max(1400),
	type: z.literal('public-key'),
	response: z.object({
		clientDataJSON: base64urlSchema.min(1).max(4000),
		attestationObject: base64urlSchema.min(1).max(20000),
		transports: z.array(z.string().max(32)).max(8).default([]),
	}),
});
export type PasskeyRegistration = z.infer<typeof passkeyRegistrationSchema>;

/** A passkey's signature, as the browser hands it back. */
export const passkeyAssertionSchema = z.object({
	id: base64urlSchema.min(1).max(1400),
	rawId: base64urlSchema.min(1).max(1400),
	type: z.literal('public-key'),
	response: z.object({
		clientDataJSON: base64urlSchema.min(1).max(4000),
		authenticatorData: base64urlSchema.min(1).max(4000),
		signature: base64urlSchema.min(1).max(2000),
		userHandle: base64urlSchema.max(200).nullable().default(null),
	}),
});
export type PasskeyAssertion = z.infer<typeof passkeyAssertionSchema>;

/** Options for one ceremony, and the ticket that names its one-time challenge. */
export const passkeyTicketSchema = z.object({ ticket: z.string().min(16).max(64) });
export const creationTicketSchema = passkeyTicketSchema.extend({ options: passkeyCreationOptionsSchema });
export type CreationTicket = z.infer<typeof creationTicketSchema>;
export const requestTicketSchema = passkeyTicketSchema.extend({ options: passkeyRequestOptionsSchema });
export type RequestTicket = z.infer<typeof requestTicketSchema>;

/* ----- requests ----- */

/** POST /api/devices/add: this device, with its new passkey, or with none (a device that uses the PIN). */
export const addDeviceSchema = z.object({
	name: deviceNameSchema,
	proof: proofWordsSchema,
	platform: devicePlatformSchema,
	pin: deviceCheckSchema,
	passkey: z.object({ ticket: z.string().min(16).max(64), credential: passkeyRegistrationSchema }).nullable(),
});
export type AddDevice = z.infer<typeof addDeviceSchema>;

/** POST /api/devices/:id/remove: ends its passkey, its sessions and its push at once. */
export const removeDeviceSchema = z.object({ pin: deviceCheckSchema });

/**
 * POST /api/devices/:id/seen: a browser that signed in with the PIN says which device it is, with the device check
 * (review R5 F12). Only a passkey proves a device; this binding is said, not proven.
 */
export const deviceSeenSchema = z.object({ pin: deviceCheckSchema });

/** POST /api/devices/passkey/sign-in: the lock screen's passkey. */
export const passkeySignInSchema = z.object({ ticket: z.string().min(16).max(64), credential: passkeyAssertionSchema });
export type PasskeySignIn = z.infer<typeof passkeySignInSchema>;
export const passkeySignInAnswerSchema = z.object({
	...unlockAnswerSchema.shape,
	device: deviceIdSchema,
});
export type PasskeySignInAnswer = z.infer<typeof passkeySignInAnswerSchema>;

/** POST /api/devices/passkey/check-options: a device check for one change, with this device's passkey. */
export const checkOptionsSchema = z.object({ device: deviceIdSchema });
/** POST /api/devices/passkey/sign-in-options (open): this device's own passkey when it is known, else any. */
export const signInOptionsSchema = z.object({ device: deviceIdSchema.nullable().default(null) });
/** POST /api/devices/add-options: the name the new passkey is saved under on the device. */
export const addOptionsSchema = z.object({ name: z.string().trim().min(1).max(80) });
/** POST /api/devices/passkey/check: the passkey's answer, swapped for a one-time code the change sends as its PIN. */
export const passkeyCheckSchema = passkeySignInSchema;
export const passkeyCheckAnswerSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
export type PasskeyCheckAnswer = z.infer<typeof passkeyCheckAnswerSchema>;

/** GET /api/devices/hint/:id (open): what the lock screen offers this device. Nothing secret. */
export const signInHintSchema = z.object({
	passkey: z.boolean(),
	name: z.string().nullable(),
	proof: z.string().nullable(),
	platform: devicePlatformSchema.nullable(),
	lastSignIn: z.string().nullable(),
	/** Whose device it is, so the PIN step after an idle lock offers the passkey to its own person only. */
	account: accountIdSchema.nullable(),
});
export type SignInHint = z.infer<typeof signInHintSchema>;

/* ----- push ----- */

/** Only the browsers' own push services: a push address anywhere else is refused (no request to inner hosts). */
export const PUSH_SERVICE_HOSTS = [
	'fcm.googleapis.com',
	'updates.push.services.mozilla.com',
	'.push.apple.com',
	'.notify.windows.com',
] as const;
export function isPushService(endpoint: string): boolean {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:' || url.port !== '') return false;
	return PUSH_SERVICE_HOSTS.some((h) => (h.startsWith('.') ? url.hostname.endsWith(h) : url.hostname === h));
}

/** A browser's push subscription (`PushSubscription.toJSON()`). */
export const pushSubscriptionSchema = z.object({
	endpoint: z.string().max(2000).refine(isPushService, 'a push address of a browser’s own push service'),
	expirationTime: z.number().nullable().default(null),
	keys: z.object({ p256dh: base64urlSchema.min(80).max(100), auth: base64urlSchema.min(16).max(32) }),
});
export type PushSubscriptionJson = z.infer<typeof pushSubscriptionSchema>;

export const subscribePushSchema = z.object({
	subscription: pushSubscriptionSchema,
	mode: pushModeSchema.default('all'),
});
/** A device's push: all, critical only or none, with the device check (review R5 F12). */
export const pushModeChangeSchema = z.object({ mode: pushModeSchema, pin: deviceCheckSchema });
/** Forgets a device's push address, with the device check (review R5 F12). */
export const pushOffSchema = z.object({ pin: deviceCheckSchema });
/** Lock-screen wording; showing names is a change, so it needs the device check. */
export const pushWordingSchema = z.object({ showNames: z.boolean(), pin: deviceCheckSchema });

/**
 * POST /api/push/quiet: quiet hours, for every device (devices brief 2 · B, Q3 A), with the device check. `off` keeps no
 * quiet hours (stored as an empty window, so nothing ever waits).
 */
export const quietHoursChangeSchema = quietHoursSchema.extend({ off: z.boolean(), pin: deviceCheckSchema });
export type QuietHoursChange = z.infer<typeof quietHoursChangeSchema>;

/* ----- Adding another device by QR code or its code (devices brief 2 · A, Q1 A) ----- */

/**
 * A device already signed in shows a one-time link (as a QR code) and a short code; the new device opens it, makes
 * its own passkey there, and the device you hold approves it with its own check. One use, 5 minutes.
 */
export const joinStateSchema = z.enum(['waiting', 'opened', 'made', 'approved', 'refused', 'expired']);
export type JoinState = z.infer<typeof joinStateSchema>;
/** The code both screens show, as `K7Q-2MX`. */
export const joinCodeTextSchema = z.string().regex(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
/** POST /api/devices/joins: the link (for the QR code), its code and when they end. */
export const joinStartedSchema = z.object({
	id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
	code: joinCodeTextSchema,
	url: z.string(),
	expiresAt: z.string(),
});
export type JoinStarted = z.infer<typeof joinStartedSchema>;
/** GET /api/devices/joins/:id: what the device that asked sees. */
export const joinViewSchema = z.object({
	id: z.string(),
	code: joinCodeTextSchema,
	state: joinStateSchema,
	expiresAt: z.string(),
	openedAt: z.string().nullable(),
	madeAt: z.string().nullable(),
	/** The new device, once it made its passkey (or chose the PIN). */
	device: z.object({ name: z.string(), proof: z.string(), platform: devicePlatformSchema }).nullable(),
});
export type JoinView = z.infer<typeof joinViewSchema>;
/** GET /api/devices/join/:token (open, behind Access): what the new device sees; its session once approved. */
export const joinPublicSchema = z.object({
	code: joinCodeTextSchema,
	/** The device that asked, by its name in Devices and alerts; null when it is not listed (signed in with the PIN). */
	askedBy: z.string().nullable(),
	state: joinStateSchema,
	expiresAt: z.string(),
	/** Handed over once, when approved: the new device's session and id. */
	session: z.string().nullable(),
	device: deviceIdSchema.nullable(),
});
export type JoinPublic = z.infer<typeof joinPublicSchema>;
/** POST /api/devices/join/code (open): the code typed on a device without a camera. */
export const joinCodeSchema = z.object({ code: z.string().trim().min(6).max(12) });
export const joinTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/) });
/** POST /api/devices/join/:token/made (open): the new device, with its new passkey, or the PIN where it has none. */
export const joinMadeSchema = z.object({
	name: deviceNameSchema,
	proof: proofWordsSchema,
	platform: devicePlatformSchema,
	passkey: z.object({ ticket: z.string().min(16).max(64), credential: passkeyRegistrationSchema }).nullable(),
	pin: deviceCheckSchema.nullable(),
});
export type JoinMade = z.infer<typeof joinMadeSchema>;
/** POST /api/devices/joins/:id/approve: the device check of the device that asked. */
export const joinApproveSchema = z.object({ pin: deviceCheckSchema });

/* ----- A phone's passkey on a device without its own (devices brief 2 · C) ----- */

/** GET /api/devices/phone-passkey: whether a listed phone has a passkey at this address (the Linux line shows then). */
export const phonePasskeySchema = z.object({ available: z.boolean(), name: z.string().nullable() });
export type PhonePasskey = z.infer<typeof phonePasskeySchema>;

/** POST /api/push/test: how many devices' push services took the test alert. */
export const pushTestAnswerSchema = z.object({ sent: z.number().int().nonnegative() });

/** POST /api/push/act (open): a button on a notification. Acknowledge and Snooze need no device check (D5). */
export const pushActSchema = z.object({
	token: z.string().min(20).max(400),
	action: z.enum(['acknowledge', 'snooze']),
});
export type PushAct = z.infer<typeof pushActSchema>;

/**
 * The push itself, its level and its buttons live in a file of their own, which the service worker imports alone
 * (`@saha-textile/release-console-contracts/push-message`). Only their types pass through here, so the package index
 * (and the console app, its API and the agent, which load it) never loads zod/mini for them.
 */
export type { PushAction, PushLevel, PushMessage } from './push-message.js';
