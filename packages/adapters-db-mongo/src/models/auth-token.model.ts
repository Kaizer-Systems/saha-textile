import { ActivationLinkChannel, AdminRole, ResetTokenPurpose, SessionAudience } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

/**
 * Single-use, hash-only, TTL-expiring token documents: password reset, email
 * verification, and admin invites. All three follow the same rule — the plaintext token
 * goes out exactly once in a message and is never recoverable from the database.
 */

export interface PasswordResetTokenDoc {
	_id: string;
	userId: string;
	tokenHash: string;
	audience: string;
	ipHash: string | null;
	userAgentHash: string | null;
	createdAt: Date;
	expiresAt: Date;
	consumedAt: Date | null;
	purpose: string;
	channel: string | null;
	sentTo: string | null;
	usableUntil: Date | null;
}

const PasswordResetTokenSchema = new Schema<PasswordResetTokenDoc>(
	{
		_id: { type: String, required: true },
		userId: { type: String, required: true },
		tokenHash: { type: String, required: true, select: false },
		audience: { type: String, enum: SessionAudience.options, required: true },
		ipHash: { type: String, default: null },
		userAgentHash: { type: String, default: null },
		expiresAt: { type: Date, required: true },
		consumedAt: { type: Date, default: null },
		/** A customer activation link only activates; a reset link only resets (consent brief, 23 Dec 2026). */
		purpose: { type: String, enum: ResetTokenPurpose.options, default: 'password_reset' },
		/** The channel an activation link went by: the one used proves only its own address. */
		channel: { type: String, enum: ActivationLinkChannel.options, default: null },
		/** The address the link was sent to, kept as issued: the link works only while the account holds it. */
		sentTo: { type: String, default: null },
		/** The link works until then; the row stays to `expiresAt` so a late tap reads "expired". */
		usableUntil: { type: Date, default: null },
	},
	{ collection: 'passwordResetTokens', timestamps: { createdAt: true, updatedAt: false } },
);

PasswordResetTokenSchema.index({ tokenHash: 1 }, { unique: true });
PasswordResetTokenSchema.index({ userId: 1 });
PasswordResetTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PasswordResetTokenModel: Model<PasswordResetTokenDoc> =
	(models.PasswordResetToken as Model<PasswordResetTokenDoc>) ??
	model<PasswordResetTokenDoc>('PasswordResetToken', PasswordResetTokenSchema);

export interface EmailVerificationTokenDoc {
	_id: string;
	userId: string;
	emailNormalized: string;
	tokenHash: string;
	createdAt: Date;
	expiresAt: Date;
	consumedAt: Date | null;
	usableUntil: Date | null;
}

const EmailVerificationTokenSchema = new Schema<EmailVerificationTokenDoc>(
	{
		_id: { type: String, required: true },
		userId: { type: String, required: true },
		emailNormalized: { type: String, required: true },
		tokenHash: { type: String, required: true, select: false },
		expiresAt: { type: Date, required: true },
		consumedAt: { type: Date, default: null },
		/** The link works until then; the row stays to `expiresAt` so a late tap reads "expired". */
		usableUntil: { type: Date, default: null },
	},
	{ collection: 'emailVerificationTokens', timestamps: { createdAt: true, updatedAt: false } },
);

EmailVerificationTokenSchema.index({ tokenHash: 1 }, { unique: true });
EmailVerificationTokenSchema.index({ userId: 1 });
EmailVerificationTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const EmailVerificationTokenModel: Model<EmailVerificationTokenDoc> =
	(models.EmailVerificationToken as Model<EmailVerificationTokenDoc>) ??
	model<EmailVerificationTokenDoc>('EmailVerificationToken', EmailVerificationTokenSchema);

/**
 * Admin invite (`adminInvites`) — the ONLY way a staff/admin account comes into
 * existence (owner lock: no admin self-registration).
 */
export interface AdminInviteDoc {
	_id: string;
	emailNormalized: string;
	role: string;
	permissions: string[];
	/** Users and Roles: the role, extras, places, names and staff ID the invitation carries (absent on older rows). */
	roleId?: string | null;
	extras?: string[];
	places?: Record<string, unknown> | null;
	firstName?: string | null;
	surname?: string | null;
	staffId?: string | null;
	invitedByUserId: string;
	tokenHash: string;
	createdAt: Date;
	expiresAt: Date;
	acceptedAt: Date | null;
	revokedAt: Date | null;
}

const AdminInviteSchema = new Schema<AdminInviteDoc>(
	{
		_id: { type: String, required: true },
		emailNormalized: { type: String, required: true },
		role: { type: String, enum: AdminRole.options, required: true },
		permissions: { type: [String], default: [] },
		roleId: { type: String, default: null },
		extras: { type: [String], default: [] },
		places: { type: Schema.Types.Mixed, default: null },
		firstName: { type: String, default: null },
		surname: { type: String, default: null },
		staffId: { type: String, default: null },
		invitedByUserId: { type: String, required: true },
		tokenHash: { type: String, required: true, select: false },
		expiresAt: { type: Date, required: true },
		acceptedAt: { type: Date, default: null },
		revokedAt: { type: Date, default: null },
	},
	{ collection: 'adminInvites', timestamps: { createdAt: true, updatedAt: false } },
);

AdminInviteSchema.index({ tokenHash: 1 }, { unique: true });
/** One outstanding invite per address; partial so a re-invite after acceptance is fine. */
AdminInviteSchema.index(
	{ emailNormalized: 1 },
	{ unique: true, partialFilterExpression: { acceptedAt: null, revokedAt: null } },
);
/** The invitations a person sent that still wait: switching the person off withdraws them. */
AdminInviteSchema.index({ invitedByUserId: 1, acceptedAt: 1, revokedAt: 1 });
/**
 * NO TTL index here on purpose: an accepted invite is part of the admin-account audit
 * trail (who invited whom, with which role) and is governed by the 7-year
 * financial/security retention tier, not by expiry.
 */

export const AdminInviteModel: Model<AdminInviteDoc> =
	(models.AdminInvite as Model<AdminInviteDoc>) ?? model<AdminInviteDoc>('AdminInvite', AdminInviteSchema);
