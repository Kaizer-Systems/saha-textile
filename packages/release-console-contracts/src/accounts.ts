/**
 * The console's accounts (brief "Console Sign-in and Access", 25 Dec 2026): each person has their own email, login ID,
 * PIN or password, devices and picture; everyone may do everything, and the audit names who did what.
 */
import { z } from 'zod';

import { deviceCheckSchema } from './device-check.js';

/** An account's own id: random, made by the console. It also draws the account's default picture. */
export const accountIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'an account id');

/** Six digits. */
const pinDigits = z.string().regex(/^\d{6}$/, '6 digits');
export const pinSchema = z.object({ pin: pinDigits });
export const changePinSchema = z.object({ current: pinDigits, next: pinDigits });

/** Who a screen shows: the name, the account behind the picture, and the photo's version when there is one. */
export const personSchema = z.object({
	/** Null for the console itself (its own timers and its servers' agents). */
	id: accountIdSchema.nullable(),
	name: z.string(),
	/** The own photo's version, asked at /api/accounts/<id>/photo/<version>; null for the default picture. */
	photo: z.string().nullable(),
});
export type Person = z.infer<typeof personSchema>;
/** A person with an account (the console itself has none). */
export const accountPersonSchema = personSchema.extend({ id: accountIdSchema });
export type AccountPerson = z.infer<typeof accountPersonSchema>;

/** What an account is known by. The login ID has no @, so what is typed at sign-in is never both. */
export const accountDetailsSchema = z.object({
	name: z.string().trim().min(1, 'your name').max(80),
	email: z.string().trim().toLowerCase().max(200).pipe(z.email('an email address')),
	login: z
		.string()
		.trim()
		.toLowerCase()
		.regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, '2 to 32 letters, digits, dots, dashes or underscores'),
});
export type AccountDetails = z.infer<typeof accountDetailsSchema>;

/** The person signed in, as their Profile and the console's top bar show them. */
export const meSchema = accountPersonSchema.extend({ email: z.string(), login: z.string() });
export type Me = z.infer<typeof meSchema>;

/* ----- signing in ----- */

/** How the PIN step opens first; both work whenever a password is set. */
export const signInMethodSchema = z.enum(['pin', 'password']);
export type SignInMethod = z.infer<typeof signInMethodSchema>;
/** A console password: 12 to 200 characters. */
export const consolePasswordSchema = z.string().min(12, 'at least 12 characters').max(200);

/** POST /api/lock/find: the email or login ID typed on the first step. */
export const findAccountSchema = z.object({ id: z.string().trim().min(1, 'your email or login ID').max(200) });
/** What the second step shows for an account: the person, and the state of their own lock. */
export const signInViewSchema = z.object({
	account: accountPersonSchema,
	/** False after the console moved here: the PIN never travels, so a joining code sets one. */
	pinSet: z.boolean(),
	passwordSet: z.boolean(),
	preferred: signInMethodSchema,
	lockedUntil: z.string().datetime().nullable(),
	triesLeft: z.number().int().nonnegative(),
});
export type SignInView = z.infer<typeof signInViewSchema>;

/** Unlocking an account with its PIN or password; `account` is null only while the console's first has no name yet. */
const whose = { account: accountIdSchema.nullable().default(null) };
export const unlockSchema = z.union([
	z.object({ ...whose, pin: pinDigits }),
	z.object({ ...whose, password: z.string().min(1).max(200) }),
]);
export type Unlock = z.infer<typeof unlockSchema>;
/** Setting or changing the password, or removing it, always needs the PIN. */
export const setPasswordSchema = z.object({ pin: pinDigits, password: consolePasswordSchema });
export const removePasswordSchema = z.object({ pin: pinDigits });
export const preferredMethodSchema = z.object({ pin: pinDigits, method: signInMethodSchema });

export const lockStatusSchema = z.object({
	/** False on a console nobody has set up: the lock screen asks for the first PIN. */
	pinSet: z.boolean(),
	/** False until the console's first account has a name, email and login ID ("One more step: make this PIN yours."). */
	named: z.boolean(),
	unlocked: z.boolean(),
	/** The signed-in person's own (or, before the first account has a name, that account's). */
	passwordSet: z.boolean(),
	preferred: signInMethodSchema,
	lockedUntil: z.string().datetime().nullable(),
	triesLeft: z.number().int().nonnegative(),
	account: meSchema.nullable(),
});
export type LockStatus = z.infer<typeof lockStatusSchema>;
/** A new session and whose it is; `named` is false when that account must first get its name, email and login ID. */
export const unlockAnswerSchema = z.object({
	session: z.string().min(32),
	account: accountIdSchema,
	named: z.boolean(),
});
export type UnlockAnswer = z.infer<typeof unlockAnswerSchema>;

/**
 * Every request says how many seconds ago its person last touched the page (a key, a click, a move). The page asks the
 * API things by itself while nobody is there, and that must not keep a PIN session open (15 idle minutes lock it).
 */
export const IDLE_HEADER = 'x-console-idle';

/* ----- Profile ----- */

/** POST /api/accounts/me: the person's own name, email and login ID, confirmed with their PIN. */
export const saveProfileSchema = accountDetailsSchema.extend({ pin: deviceCheckSchema });
export type SaveProfile = z.infer<typeof saveProfileSchema>;
/** The side, in pixels, of the square every photo is kept at. */
export const PHOTO_SIDE = 256;
/** The largest photo a person may choose, before the page cuts its middle square: 10 MB. */
export const PHOTO_FILE_BYTES = 10 * 1024 * 1024;
/** The kinds of photo a person may choose. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** POST /api/accounts/me/photo: the middle square as a JPEG of 256 × 256, in base64. */
export const savePhotoSchema = z.object({
	image: z
		.string()
		.min(1)
		.max(340_000, 'a smaller picture')
		.regex(/^[A-Za-z0-9+/]+={0,2}$/, 'base64'),
});

/* ----- Console settings › Accounts ----- */

export const accountRowSchema = meSchema.extend({
	/** "PIN", "Password", and each way its devices sign in ("Touch ID"); empty after a move, until a code sets a PIN. */
	signsInWith: z.array(z.string()),
	lastSignIn: z.string().nullable(),
	/** This row is the person asking. */
	current: z.boolean(),
});
export type AccountRow = z.infer<typeof accountRowSchema>;
export const accountRowsSchema = z.array(accountRowSchema);

/** POST /api/accounts: someone new. Nothing is added until they open the code and choose their PIN. */
export const addAccountSchema = accountDetailsSchema.extend({ pin: deviceCheckSchema });
export type AddAccount = z.infer<typeof addAccountSchema>;
/** POST /api/accounts/:id/reset and /remove: the PIN of the person asking. */
export const accountCheckSchema = z.object({ pin: deviceCheckSchema });

/** A joining code: a one-time link (for the QR code) and the short code, for 5 minutes. */
export const accountCodeSchema = z.object({
	id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
	name: z.string(),
	/** `join` for someone new, `reset` for a PIN given again. */
	kind: z.enum(['join', 'reset']),
	code: z.string().regex(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/),
	url: z.string(),
	expiresAt: z.string(),
});
export type AccountCode = z.infer<typeof accountCodeSchema>;
export const accountCodeStateSchema = z.enum(['waiting', 'opened', 'joined', 'expired']);
export type AccountCodeState = z.infer<typeof accountCodeStateSchema>;
/** GET /api/accounts/codes/:id: how far the code has got, for the dialog that shows it. */
export const accountCodeViewSchema = z.object({ state: accountCodeStateSchema, expiresAt: z.string() });
export type AccountCodeView = z.infer<typeof accountCodeViewSchema>;

/** GET /api/accounts/join/:token (open): who the code is for. */
export const accountInviteSchema = z.object({
	person: accountPersonSchema,
	login: z.string(),
	kind: accountCodeSchema.shape.kind,
	expiresAt: z.string(),
});
export type AccountInvite = z.infer<typeof accountInviteSchema>;

/** POST /api/devices/join/code (open): the typed code's link, and whether it adds a device or lets a person in. */
export const joinCodeAnswerSchema = z.object({ token: z.string(), kind: z.enum(['device', 'account']) });
export type JoinCodeAnswer = z.infer<typeof joinCodeAnswerSchema>;
