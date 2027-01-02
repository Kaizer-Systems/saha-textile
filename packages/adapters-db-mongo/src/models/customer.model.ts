import { CustomerStatus } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { IS_TEXT } from './is-text';

/**
 * Every status that still HOLDS an email/phone, derived from the contract enum.
 *
 * Spelled as `$in` over the live statuses rather than the obvious `$ne: 'deleted'`, because
 * MongoDB does not accept `$ne` in a partial index filter — it refuses the whole specification
 * with "Expression not supported in partial index: $not". That refusal is silent under
 * mongoose's `autoIndex`, so the index simply stayed at its older definition while the source
 * read as though soft delete released the address. It did not.
 *
 * Derived from the enum, so a status added later is covered without anybody remembering to
 * come back here.
 */
/**
 * The statuses whose email and mobile stay taken: all but `deleted`. A lookup by either names them the same way, as the
 * two unique indexes below do; `{ $ne: 'deleted' }` finds the same customers by reading every one of them.
 */
export const UNIQUENESS_HOLDING_STATUSES = CustomerStatus.options.filter((status) => status !== 'deleted');

/**
 * Storefront customer (`customers`).
 *
 * Password hashes live in `passwordCredentials`; login links in `authIdentities`
 * (auth §7.2 / §7.3). Operator-only fields live on `AdminUserModel`.
 * Reserved arrays (`contacts`, `savedSizes`, `measurementProfiles`) exist so the
 * collection is not reshaped again shortly (`DEC-ACCOUNT-SEPARATION` D9).
 */
export interface CustomerDoc {
	_id: string;
	email: string | null;
	emailVerified: boolean;
	phone: string | null;
	phoneVerified: boolean;
	displayName?: string;
	status: string;
	/** When the customer finished signing up themselves. Null for one staff made who never did. */
	activatedAt: Date | null;
	/** Status held when soft-deleted, so a restore can put it back. Null while live. */
	statusBeforeDelete: string | null;
	deletedAt: Date | null;
	tokenVersion: number;
	failedLoginAttempts: number;
	lastLoginAt: Date | null;
	addresses: unknown[];
	contacts: unknown[];
	savedSizes: unknown[];
	measurementProfiles: unknown[];
	guestCartId: string | null;
	preferredLocale?: string;
	consent?: Record<string, unknown>;
	createdAt?: Date;
	updatedAt?: Date;
}

const CustomerSchema = new Schema<CustomerDoc>(
	{
		_id: { type: String, required: true },
		email: { type: String, default: null },
		emailVerified: { type: Boolean, default: false },
		phone: { type: String, default: null },
		phoneVerified: { type: Boolean, default: false },
		displayName: { type: String },
		status: { type: String, enum: CustomerStatus.options, default: 'active' },
		activatedAt: { type: Date, default: null },
		statusBeforeDelete: { type: String, enum: UNIQUENESS_HOLDING_STATUSES, default: null },
		deletedAt: { type: Date, default: null },
		tokenVersion: { type: Number, default: 0 },
		failedLoginAttempts: { type: Number, default: 0 },
		lastLoginAt: { type: Date, default: null },
		addresses: { type: [Schema.Types.Mixed], default: [] },
		contacts: { type: [Schema.Types.Mixed], default: [] },
		savedSizes: { type: [Schema.Types.Mixed], default: [] },
		measurementProfiles: { type: [Schema.Types.Mixed], default: [] },
		guestCartId: { type: String, default: null },
		preferredLocale: { type: String, default: 'en' },
		consent: { type: Schema.Types.Mixed },
	},
	{ collection: COLLECTION_NAMES.Customer, timestamps: true },
);

// Soft-deleted rows release email/phone uniqueness so a reclaimed address can be re-created.
CustomerSchema.index(
	{ email: 1 },
	{
		unique: true,
		partialFilterExpression: { email: IS_TEXT, status: { $in: UNIQUENESS_HOLDING_STATUSES } },
	},
);
CustomerSchema.index(
	{ phone: 1 },
	{
		unique: true,
		partialFilterExpression: { phone: IS_TEXT, status: { $in: UNIQUENESS_HOLDING_STATUSES } },
	},
);
CustomerSchema.index({ guestCartId: 1 }, { partialFilterExpression: { guestCartId: IS_TEXT } });
CustomerSchema.index({ status: 1 });
// The customer list, newest first: its own order to its end, so no page of it is sorted in memory.
CustomerSchema.index({ createdAt: -1, _id: -1 });
CustomerSchema.index({ status: 1, createdAt: -1, _id: -1 });

export const CustomerModel: Model<CustomerDoc> =
	(models.Customer as Model<CustomerDoc>) ?? model<CustomerDoc>('Customer', CustomerSchema);

/**
 * Of the accounts a look-up by phone found, the one that counts: the account saved under the number as it was read, else
 * the one an older save kept as it was typed. The unique index compares texts, so it lets both stand for one phone.
 */
export const heldAs = <Row extends Pick<CustomerDoc, 'phone'>>(phone: string, rows: readonly Row[]): Row | undefined =>
	rows.find((row) => row.phone === phone) ?? rows[0];
