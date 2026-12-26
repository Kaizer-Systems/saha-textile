import {
	ConsentLocale,
	ConsentWordingKey,
	EmailOfferState,
	OfferAction,
	OfferChannel,
	OfferSource,
	OfferStopHow,
	SmsOfferState,
	TermsSource,
} from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { IS_TEXT } from './is-text';

/**
 * Marketing consent (consent brief, all 13 cards approved by the owner on 23 Dec 2026): one record per person
 * (`marketingConsents`), one shared add-only history (`marketingConsentEvents`), and the terms ticks
 * (`termsAcceptances`). Stored in the shape of their contracts with `_id` for `id`; dates as ISO text.
 */

/** One switch: copies of the newest history row for its channel, written in the same transaction as that row. */
export interface OfferSwitchDoc {
	state: string;
	since: string | null;
	address: string | null;
	eventId: string | null;
}

export interface MarketingConsentDoc {
	_id: string;
	customerId: string | null;
	guestEmail: string | null;
	email: OfferSwitchDoc;
	sms: OfferSwitchDoc;
	/** A Date only while a guest waits for the confirmation: the TTL index removes the record then. */
	expireAt: Date | null;
	createdAt: string;
	updatedAt: string;
}

const switchSchema = (states: readonly string[]) =>
	new Schema<OfferSwitchDoc>(
		{
			state: { type: String, enum: states, default: 'off' },
			since: { type: String, default: null },
			address: { type: String, default: null },
			eventId: { type: String, default: null },
		},
		{ _id: false },
	);

const MarketingConsentSchema = new Schema<MarketingConsentDoc>(
	{
		_id: { type: String, required: true },
		customerId: { type: String, default: null },
		guestEmail: { type: String, default: null },
		email: { type: switchSchema(EmailOfferState.options), required: true },
		sms: { type: switchSchema(SmsOfferState.options), required: true },
		expireAt: { type: Date, default: null },
		createdAt: { type: String, required: true },
		updatedAt: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.MarketingConsent, versionKey: false },
);

/** Once per: one record per customer, one per guest email (`once-per.ts`). */
export const CONSENT_CUSTOMER_KEY = {
	key: { customerId: 1 },
	partialFilterExpression: { customerId: IS_TEXT },
} as const;
export const CONSENT_GUEST_KEY = {
	key: { guestEmail: 1 },
	partialFilterExpression: { guestEmail: IS_TEXT },
} as const;
MarketingConsentSchema.index(CONSENT_CUSTOMER_KEY.key, {
	unique: true,
	partialFilterExpression: CONSENT_CUSTOMER_KEY.partialFilterExpression,
});
MarketingConsentSchema.index(CONSENT_GUEST_KEY.key, {
	unique: true,
	partialFilterExpression: CONSENT_GUEST_KEY.partialFilterExpression,
});
/** The senders' lists: records with offers on by a channel, in id order. */
MarketingConsentSchema.index({ 'email.state': 1, _id: 1 });
MarketingConsentSchema.index({ 'sms.state': 1, _id: 1 });
/** An unconfirmed guest is removed when its wait ends; rows with no date never expire. */
MarketingConsentSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const MarketingConsentModel: Model<MarketingConsentDoc> =
	(models.MarketingConsent as Model<MarketingConsentDoc>) ??
	model<MarketingConsentDoc>('MarketingConsent', MarketingConsentSchema);

export interface MarketingConsentEventDoc {
	_id: string;
	consentId: string;
	channels: string[];
	action: string;
	source: string;
	destinations: { email: string | null; sms: string | null };
	wording: { key: string; date: string; locale: string; text: string } | null;
	ipHash: string | null;
	userAgentHash: string | null;
	admin: { staffId: string; staffName: string; how: string; note: string | null } | null;
	requestKey: string | null;
	at: string;
}

const MarketingConsentEventSchema = new Schema<MarketingConsentEventDoc>(
	{
		_id: { type: String, required: true },
		consentId: { type: String, required: true },
		channels: { type: [{ type: String, enum: OfferChannel.options }], required: true },
		action: { type: String, enum: OfferAction.options, required: true },
		source: { type: String, enum: OfferSource.options, required: true },
		destinations: {
			type: new Schema(
				{ email: { type: String, default: null }, sms: { type: String, default: null } },
				{ _id: false },
			),
			required: true,
		},
		wording: {
			type: new Schema(
				{
					key: { type: String, enum: ConsentWordingKey.options, required: true },
					date: { type: String, required: true },
					locale: { type: String, enum: ConsentLocale.options, required: true },
					text: { type: String, required: true },
				},
				{ _id: false },
			),
			default: null,
		},
		ipHash: { type: String, default: null },
		userAgentHash: { type: String, default: null },
		admin: {
			type: new Schema(
				{
					staffId: { type: String, required: true },
					staffName: { type: String, required: true },
					how: { type: String, enum: OfferStopHow.options, required: true },
					note: { type: String, default: null },
				},
				{ _id: false },
			),
			default: null,
		},
		requestKey: { type: String, default: null },
		at: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.MarketingConsentEvent, versionKey: false },
);

/** Once per: one history row per request (`once-per.ts`). */
export const CONSENT_REQUEST_KEY = {
	key: { requestKey: 1 },
	partialFilterExpression: { requestKey: IS_TEXT },
} as const;
MarketingConsentEventSchema.index(CONSENT_REQUEST_KEY.key, {
	unique: true,
	partialFilterExpression: CONSENT_REQUEST_KEY.partialFilterExpression,
});
/** The admin's Offers tab: a record's history, newest first. */
MarketingConsentEventSchema.index({ consentId: 1, at: -1 });

export const MarketingConsentEventModel: Model<MarketingConsentEventDoc> =
	(models.MarketingConsentEvent as Model<MarketingConsentEventDoc>) ??
	model<MarketingConsentEventDoc>('MarketingConsentEvent', MarketingConsentEventSchema);

export interface TermsAcceptanceDoc {
	_id: string;
	customerId: string;
	at: string;
	termsVersion: number;
	privacyVersion: number;
	source: string;
	ipHash: string | null;
	requestKey: string;
}

const TermsAcceptanceSchema = new Schema<TermsAcceptanceDoc>(
	{
		_id: { type: String, required: true },
		customerId: { type: String, required: true },
		at: { type: String, required: true },
		termsVersion: { type: Number, required: true },
		privacyVersion: { type: Number, required: true },
		source: { type: String, enum: TermsSource.options, required: true },
		ipHash: { type: String, default: null },
		requestKey: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.TermsAcceptance, versionKey: false },
);

/** Once per: one terms row per request (`once-per.ts`). */
TermsAcceptanceSchema.index({ requestKey: 1 }, { unique: true });
TermsAcceptanceSchema.index({ customerId: 1, at: -1 });

export const TermsAcceptanceModel: Model<TermsAcceptanceDoc> =
	(models.TermsAcceptance as Model<TermsAcceptanceDoc>) ??
	model<TermsAcceptanceDoc>('TermsAcceptance', TermsAcceptanceSchema);
