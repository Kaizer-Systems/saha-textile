import { AdminRole, AdminUserStatus, PreferredLoginMethod } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { IS_TEXT } from './is-text';

/**
 * Back-office operator (`adminUsers`).
 *
 * Password/PIN hashes live in `passwordCredentials` / `pinCredentials` (auth §7.3 / §7.3A).
 * Customer fields do not live here (`DEC-ACCOUNT-SEPARATION`).
 */
export interface AdminUserDoc {
	_id: string;
	email: string | null;
	emailVerified: boolean;
	username: string | null;
	/** The staff ID (pamo4004): given once, never changed. Absent while an older account waits for its names. */
	staffId?: string | null;
	firstName?: string | null;
	surname?: string | null;
	displayName?: string;
	phone?: string | null;
	role: 'staff' | 'admin';
	status: string;
	preferredLoginMethod: string;
	permissions: string[];
	tokenVersion: number;
	permissionsVersion: number;
	failedLoginAttempts: number;
	lastLoginAt: Date | null;
	/** What the person read in the bell: each line with the number it said then (`bell-read.repository.ts`). */
	bellRead?: { line: string; count: number }[];
	adminProfile?: Record<string, unknown>;
	createdAt?: Date;
	updatedAt?: Date;
}

const AdminUserSchema = new Schema<AdminUserDoc>(
	{
		_id: { type: String, required: true },
		email: { type: String, default: null },
		emailVerified: { type: Boolean, default: false },
		username: { type: String, default: null },
		staffId: { type: String, default: null },
		firstName: { type: String, default: null },
		surname: { type: String, default: null },
		displayName: { type: String },
		phone: { type: String, default: null },
		role: { type: String, enum: AdminRole.options, required: true },
		// Four states, matching `AdminUserStatus` — no `deleted`. An operator is deactivated
		// (`disabled`), never deleted, so the audit trail keeps its subject and the email stays
		// claimed. The contract narrowed on 2026-08-15; this enum had stayed at the customer's
		// five, which would have let a write reach a state no contract could describe.
		status: { type: String, enum: AdminUserStatus.options, default: 'active' },
		preferredLoginMethod: { type: String, enum: PreferredLoginMethod.options, default: 'password' },
		permissions: { type: [String], default: [] },
		tokenVersion: { type: Number, default: 0 },
		permissionsVersion: { type: Number, default: 0 },
		failedLoginAttempts: { type: Number, default: 0 },
		lastLoginAt: { type: Date, default: null },
		bellRead: {
			type: [{ _id: false, line: { type: String, required: true }, count: { type: Number, required: true } }],
			default: [],
		},
		adminProfile: { type: Schema.Types.Mixed },
	},
	{ collection: COLLECTION_NAMES.AdminUser, timestamps: true },
);

AdminUserSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: IS_TEXT } });
AdminUserSchema.index({ username: 1 }, { unique: true, partialFilterExpression: { username: IS_TEXT } });
/** One account per staff ID (`once-per.ts`); the reservation below is what keeps it unique across invitations too. */
export const ACCOUNT_STAFF_ID_KEY = {
	key: { staffId: 1 },
	partialFilterExpression: { staffId: IS_TEXT },
} as const;
AdminUserSchema.index(ACCOUNT_STAFF_ID_KEY.key, {
	unique: true,
	partialFilterExpression: ACCOUNT_STAFF_ID_KEY.partialFilterExpression,
});
AdminUserSchema.index({ role: 1, status: 1 });

export const AdminUserModel: Model<AdminUserDoc> =
	(models.AdminUser as Model<AdminUserDoc>) ?? model<AdminUserDoc>('AdminUser', AdminUserSchema);

/**
 * One record per staff ID ever given (`staffIdReservations`, `_id` = the ID). Claimed with one insert when an
 * invitation is sent or an older account gets its ID, and never deleted: an ID is never reused. The `_id` is unique
 * by nature, so two API copies drawing the same number end with one claim.
 */
export interface StaffIdReservationDoc {
	_id: string;
	reservedFor: 'invite' | 'account';
	refId: string;
	reservedAt: Date;
}

const StaffIdReservationSchema = new Schema<StaffIdReservationDoc>(
	{
		_id: { type: String, required: true },
		reservedFor: { type: String, enum: ['invite', 'account'], required: true },
		refId: { type: String, required: true },
		reservedAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.StaffIdReservation, timestamps: false },
);

export const StaffIdReservationModel: Model<StaffIdReservationDoc> =
	(models.StaffIdReservation as Model<StaffIdReservationDoc>) ??
	model<StaffIdReservationDoc>('StaffIdReservation', StaffIdReservationSchema);
