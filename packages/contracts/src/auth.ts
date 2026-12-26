import { z } from 'zod';

import { Id, isCalendarDate } from './common';
import { Customer } from './customer';
import { ConsentLocale, RequestKey, ShownWording, TermsVersions } from './marketing-consent';
import { SessionInfo } from './session';

/**
 * Password policy floor (owner lock 2026-06-29): minimum 12 characters for BOTH
 * storefront and admin. Length only — the common-password denylist is a domain
 * policy check, not a schema regex: `evaluatePassword` in
 * `packages/core-domain/src/auth/password-policy.ts`, enforced by the API on every
 * path that sets a password. A refusal returns `validation_failed` with a
 * `password_*` issue code.
 *
 * Strength deliberately does NOT live here. This schema is shared with the browser,
 * and a client is the one place credential policy must never be enforced.
 */
export const Password = z.string().min(12).max(256);
export type Password = z.infer<typeof Password>;

/** 6-digit OTP code (owner lock 2026-07-05: CSPRNG, HMAC-stored, single-active, TTL 600s). */
export const OtpCode = z.string().regex(/^\d{6}$/, 'must be a 6-digit code');
export type OtpCode = z.infer<typeof OtpCode>;

/**
 * What an OTP challenge is for (`otpChallenges.purpose`).
 *
 * A purpose is part of the lookup key, so it is what stops a code minted for one thing being
 * spent on another. `change_contact` is its own value rather than borrowing `register` for
 * exactly that reason: the two would collide on the same address — a signup code could confirm
 * somebody's contact change, and a contact-change send would overwrite a live signup challenge.
 */
export const OtpPurpose = z.enum(['login', 'register', 'verify_email', 'reset_password', 'step_up', 'change_contact']);
export type OtpPurpose = z.infer<typeof OtpPurpose>;

/** Channel an OTP is delivered on (channel-direct via NotificationPort — no provider OTP widget). */
export const OtpChannel = z.enum(['email', 'sms', 'whatsapp']);
export type OtpChannel = z.infer<typeof OtpChannel>;

/** `POST /auth/storefront/register` */
export const RegisterStorefrontRequest = z.object({
	email: z.email(),
	password: Password,
	displayName: z.string().min(1).max(120).optional(),
	marketingOptIn: z.boolean().optional(),
	guestCartId: Id.optional(),
});
export type RegisterStorefrontRequest = z.infer<typeof RegisterStorefrontRequest>;

/**
 * An email address or a phone number, as the person typed it.
 *
 * Both are login credentials under `DEC-SIGNUP-VERIFICATION` — both are OTP-verified before an
 * account exists, so either identifies its owner exactly as well as the other. Validated only
 * for shape here; which column it resolves against is the server's decision, and a caller must
 * not be able to steer that by claiming a value is "an email".
 */
export const CustomerIdentifier = z
	.string()
	.trim()
	.min(3)
	.max(254)
	.refine((value) => value.includes('@') || /^\+?[0-9]{6,20}$/.test(value), {
		message: 'must be an email address or a phone number',
	});
export type CustomerIdentifier = z.infer<typeof CustomerIdentifier>;

/** `POST /auth/storefront/login/password` */
export const PasswordLoginRequest = z.object({
	/**
	 * Email or phone. `email` is retained as an accepted alias so an older client keeps working
	 * through the transition; the server reads `identifier` when both are present.
	 */
	identifier: CustomerIdentifier.optional(),
	email: z.email().optional(),
	/** Login accepts any length (legacy passwords may predate policy); policy applies on set/change. */
	password: z.string().min(1).max(256),
	rememberMe: z.boolean().optional(),
	guestCartId: Id.optional(),
});
export type PasswordLoginRequest = z.infer<typeof PasswordLoginRequest>;

/** `POST /auth/storefront/login/email-otp/request` — response is ALWAYS generic (anti-enumeration lock). */
export const EmailOtpRequest = z.object({
	identifier: CustomerIdentifier.optional(),
	email: z.email().optional(),
	/** Sign-in codes only: a sign-up's codes belong to the sign-up in flight and are sent by its own route. */
	purpose: z.literal('login'),
});
export type EmailOtpRequest = z.infer<typeof EmailOtpRequest>;

/** `POST /auth/storefront/login/email-otp/verify` — single-use; consumes the challenge. */
export const EmailOtpVerifyRequest = z.object({
	identifier: CustomerIdentifier.optional(),
	email: z.email().optional(),
	code: OtpCode,
	/** Same "remember me" the password path takes — the choice belongs to the sign-in, not the proof. */
	rememberMe: z.boolean().optional(),
	guestCartId: Id.optional(),
});
export type EmailOtpVerifyRequest = z.infer<typeof EmailOtpVerifyRequest>;

/** `POST /auth/storefront/password/forgot` — response is ALWAYS generic (anti-enumeration). */
export const PasswordForgotRequest = z.object({
	identifier: CustomerIdentifier.optional(),
	email: z.email().optional(),
});
export type PasswordForgotRequest = z.infer<typeof PasswordForgotRequest>;

/** `POST /auth/storefront/password/reset` — revokes all sessions on success. */
export const PasswordResetRequest = z.object({
	token: z.string().min(1),
	newPassword: Password,
});
export type PasswordResetRequest = z.infer<typeof PasswordResetRequest>;

/**
 * `POST /auth/storefront/password/set` — set or change the password of the SIGNED-IN account.
 *
 * Distinct from `password/reset`, which is unauthenticated and spends a mailed token. This one
 * needs a live session PLUS fresh credential proof, because a stolen session must not be able to
 * mint a permanent new way in. Same freshness rule as connect/disconnect: the current password
 * when one is set, otherwise a one-time code — which is the path every social-only account takes
 * to acquire its first password.
 */
export const SetPasswordRequest = z.object({
	newPassword: Password,
	/** Freshness proof. Exactly one applies, decided by whether a password already exists. */
	password: z.string().min(1).max(256).optional(),
	otpCode: z
		.string()
		.regex(/^\d{6}$/)
		.optional(),
});
export type SetPasswordRequest = z.infer<typeof SetPasswordRequest>;

/**
 * Why an account link (activation, "verify your email") did nothing, told apart only for the shop's toast ("This link
 * has already been used." / "This link has expired." / "This link no longer works. Please ask for a new one."): none of
 * them says whose account it is. A link staff ended by sending a newer one reads as expired; an unknown one, one sent to
 * an email or mobile the account no longer has and one of a blocked account read as no longer working.
 */
export const AccountLinkErrorCode = z.enum(['link_used', 'link_expired', 'link_invalid']);
export type AccountLinkErrorCode = z.infer<typeof AccountLinkErrorCode>;

/** `POST /auth/storefront/activate/read` — the activation page asks what to show. Opening a link changes nothing. */
export const ActivationReadRequest = z.object({ token: z.string().min(1).max(200) });
export type ActivationReadRequest = z.infer<typeof ActivationReadRequest>;

/**
 * The sign-up form, filled in and disabled (consent brief, owner 23 Dec 2026). `proves` is the address this link came
 * to: opening it proves that one (shown Verified); the other keeps its Verify button. `terms` are the versions of the
 * Terms and Privacy pages now, to send back with Activate Account.
 */
export const ActivationReadResponse = z.object({
	displayName: z.string().nullable(),
	email: z.string().nullable(),
	phone: z.string().nullable(),
	proves: z.enum(['email', 'sms']),
	emailVerified: z.boolean(),
	phoneVerified: z.boolean(),
	terms: TermsVersions,
});
export type ActivationReadResponse = z.infer<typeof ActivationReadResponse>;

/**
 * `POST /auth/storefront/activate` — Activate Account, for a customer staff created (consent brief, owner 23 Dec 2026,
 * question 6 A with an OPTIONAL password): the terms box (needed), the offers box (optional) and, if the customer wants
 * one, a password typed twice. In one transaction the link is claimed, the account's other activation links end, the
 * account turns active, the address the link came to is marked proven, the terms row is written and, when ticked, both
 * offer switches turn on. The answer signs the customer in. A used, expired or unknown link changes nothing and is
 * refused with an `AccountLinkErrorCode`.
 */
export const ActivateCustomerRequest = z
	.object({
		token: z.string().min(1).max(200),
		termsAccepted: z.literal(true),
		offers: z.boolean().default(false),
		/** Which version of the offers box's words the page showed (newest when left out). */
		offersWording: ShownWording.optional(),
		/** The page versions shown (from `ActivationReadResponse.terms`); the current ones when left out. */
		termsVersions: TermsVersions.optional(),
		/** Optional: an account without one signs in later with a one-time code, Google or Facebook. */
		password: Password.optional(),
		passwordConfirm: z.string().max(256).optional(),
		locale: ConsentLocale.optional(),
		requestKey: RequestKey.optional(),
	})
	.superRefine((value, ctx) => {
		if ((value.password ?? '') !== (value.passwordConfirm ?? '')) {
			ctx.addIssue({ code: 'custom', path: ['passwordConfirm'], message: 'password_confirm_mismatch' });
		}
	});
export type ActivateCustomerRequest = z.infer<typeof ActivateCustomerRequest>;

/**
 * Generic accepted response for enumeration-safe endpoints (OTP request, forgot
 * password): identical whether or not the account exists (owner lock 2026-07-02).
 */
export const GenericAcceptedResponse = z.object({
	message: z.string().min(1),
});
export type GenericAcceptedResponse = z.infer<typeof GenericAcceptedResponse>;

/**
 * Browser auth success response. Cookies carry the session — this body NEVER
 * contains access or refresh tokens (cookie-session lock 2026-06-29).
 */
export const AuthSessionResponse = z.object({
	user: Customer,
	session: SessionInfo,
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponse>;

/** `GET /auth/csrf` response — the app echoes this token; it is also set as the `st_csrf` cookie (double-submit). */
export const CsrfTokenResponse = z.object({
	csrfToken: z.string().min(1),
});
export type CsrfTokenResponse = z.infer<typeof CsrfTokenResponse>;

/**
 * Whether this browser's session stopped working because everyone was signed out after a key leak:
 * the day it happened (`yyyy-mm-dd`), shown on the sign-in page for 30 days, or null.
 */
export const SessionNoticeResponse = z.object({
	signedOutAt: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.refine(isCalendarDate, 'must be a calendar date')
		.nullable(),
});
export type SessionNoticeResponse = z.infer<typeof SessionNoticeResponse>;

/**
 * Redeems an email-verification token.
 *
 * Previously an anonymous `z.object({ token })` inline in the route decorator — the only
 * request in the auth family that was not already a named contract, and therefore the one
 * shape no client could import.
 */
export const EmailVerificationRequest = z.object({
	token: z.string().min(1),
});
export type EmailVerificationRequest = z.infer<typeof EmailVerificationRequest>;

/**
 * `POST /auth/storefront/email/verify` answer: the email is marked proven and, for an account that may sign in, the
 * customer is signed in (the link proved the address, as a one-time code would). A used, expired or unknown link
 * changes nothing and is refused with an `AccountLinkErrorCode`.
 */
export const EmailVerificationResult = z.object({
	user: Customer.nullable(),
	session: SessionInfo.nullable(),
});
export type EmailVerificationResult = z.infer<typeof EmailVerificationResult>;
