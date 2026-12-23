import type { MarketingConsent, MarketingConsentEvent, OfferChannel, TermsAcceptance } from '@saha-textile/contracts';
import {
	ConsentRecordTakenError,
	RepeatedConsentRequestError,
	type MarketingConsentRepository,
	type PageQuery,
	type Paginated,
	type TermsAcceptanceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	MarketingConsentEventModel,
	type MarketingConsentEventDoc,
	MarketingConsentModel,
	type MarketingConsentDoc,
	TermsAcceptanceModel,
	type TermsAcceptanceDoc,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

const isDuplicate = (error: unknown): error is { code: number; keyPattern?: Record<string, unknown> } =>
	(error as { code?: number })?.code === 11000;

const toRecord = (doc: MarketingConsentDoc): MarketingConsent => ({
	id: doc._id,
	customerId: doc.customerId ?? null,
	guestEmail: doc.guestEmail ?? null,
	email: {
		state: doc.email.state as MarketingConsent['email']['state'],
		since: doc.email.since,
		address: doc.email.address,
		eventId: doc.email.eventId,
	},
	sms: {
		state: doc.sms.state as MarketingConsent['sms']['state'],
		since: doc.sms.since,
		address: doc.sms.address,
		eventId: doc.sms.eventId,
	},
	expireAt: doc.expireAt ? new Date(doc.expireAt).toISOString() : null,
	createdAt: doc.createdAt,
	updatedAt: doc.updatedAt,
});

const toDoc = (record: MarketingConsent): MarketingConsentDoc => {
	const { id, expireAt, ...rest } = record;
	return { _id: id, ...rest, expireAt: expireAt ? new Date(expireAt) : null };
};

const toEvent = (doc: MarketingConsentEventDoc): MarketingConsentEvent => ({
	id: doc._id,
	consentId: doc.consentId,
	channels: doc.channels as OfferChannel[],
	action: doc.action as MarketingConsentEvent['action'],
	source: doc.source as MarketingConsentEvent['source'],
	destinations: { email: doc.destinations.email, sms: doc.destinations.sms },
	wording: doc.wording ? ({ ...doc.wording } as MarketingConsentEvent['wording']) : null,
	ipHash: doc.ipHash,
	userAgentHash: doc.userAgentHash,
	admin: doc.admin ? ({ ...doc.admin } as MarketingConsentEvent['admin']) : null,
	requestKey: doc.requestKey,
	at: doc.at,
});

/**
 * Marketing consent records and their history. A record and the row that changed it are written in the caller's
 * transaction (the session travels with the async context), the row first, so a repeated request key stops the record
 * write too. The history is never updated or deleted.
 */
export class MongoMarketingConsentRepository implements MarketingConsentRepository {
	async findById(id: string): Promise<MarketingConsent | null> {
		const doc = await MarketingConsentModel.findById(id, null, { session: sessionFrom() })
			.lean<MarketingConsentDoc>()
			.exec();
		return doc ? toRecord(doc) : null;
	}

	async findByCustomer(customerId: string): Promise<MarketingConsent | null> {
		const doc = await MarketingConsentModel.findOne({ customerId }, null, { session: sessionFrom() })
			.lean<MarketingConsentDoc>()
			.exec();
		return doc ? toRecord(doc) : null;
	}

	async findByGuestEmail(email: string): Promise<MarketingConsent | null> {
		const doc = await MarketingConsentModel.findOne({ guestEmail: email }, null, { session: sessionFrom() })
			.lean<MarketingConsentDoc>()
			.exec();
		return doc ? toRecord(doc) : null;
	}

	async save(
		record: MarketingConsent,
		event: MarketingConsentEvent | null,
		isNew: boolean,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		if (event) {
			const { id, ...rest } = event;
			try {
				await MarketingConsentEventModel.create([{ _id: id, ...rest }], { session });
			} catch (error) {
				if (isDuplicate(error)) throw new RepeatedConsentRequestError(event.requestKey ?? id);
				throw error;
			}
		}
		const doc = toDoc(record);
		if (isNew) {
			try {
				await MarketingConsentModel.create([doc], { session });
			} catch (error) {
				if (isDuplicate(error)) throw new ConsentRecordTakenError();
				throw error;
			}
			return;
		}
		const { _id, ...fields } = doc;
		await MarketingConsentModel.updateOne({ _id }, { $set: fields }, { session }).exec();
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await MarketingConsentModel.deleteOne({ _id: id }, { session: sessionFrom(context) }).exec();
	}

	async findEvent(id: string): Promise<MarketingConsentEvent | null> {
		const doc = await MarketingConsentEventModel.findById(id).lean<MarketingConsentEventDoc>().exec();
		return doc ? toEvent(doc) : null;
	}

	async listEvents(consentId: string, page: PageQuery): Promise<Paginated<MarketingConsentEvent>> {
		const pageNumber = page.page && page.page > 0 ? page.page : 1;
		const pageSize = page.pageSize && page.pageSize > 0 ? page.pageSize : 20;
		const [docs, total] = await Promise.all([
			MarketingConsentEventModel.find({ consentId })
				.sort({ at: -1, _id: -1 })
				.skip((pageNumber - 1) * pageSize)
				.limit(pageSize)
				.lean<MarketingConsentEventDoc[]>()
				.exec(),
			MarketingConsentEventModel.countDocuments({ consentId }).exec(),
		]);
		return { items: docs.map(toEvent), total, page: pageNumber, pageSize };
	}

	async listOn(channel: OfferChannel, afterId: string | null, limit: number): Promise<MarketingConsent[]> {
		const docs = await MarketingConsentModel.find({
			[`${channel}.state`]: 'on',
			...(afterId ? { _id: { $gt: afterId } } : {}),
		})
			.sort({ _id: 1 })
			.limit(limit)
			.lean<MarketingConsentDoc[]>()
			.exec();
		return docs.map(toRecord);
	}
}

const toTerms = (doc: TermsAcceptanceDoc): TermsAcceptance => ({
	id: doc._id,
	customerId: doc.customerId,
	at: doc.at,
	termsVersion: doc.termsVersion,
	privacyVersion: doc.privacyVersion,
	source: doc.source as TermsAcceptance['source'],
	ipHash: doc.ipHash,
	requestKey: doc.requestKey,
});

/** Terms ticks, add-only. A repeated request key writes nothing and is refused as repeated. */
export class MongoTermsAcceptanceRepository implements TermsAcceptanceRepository {
	async append(row: TermsAcceptance, context?: TransactionContext): Promise<TermsAcceptance> {
		const { id, ...rest } = row;
		try {
			await TermsAcceptanceModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
			return row;
		} catch (error) {
			if (isDuplicate(error)) throw new RepeatedConsentRequestError(row.requestKey);
			throw error;
		}
	}

	async listForCustomer(customerId: string): Promise<TermsAcceptance[]> {
		const docs = await TermsAcceptanceModel.find({ customerId })
			.sort({ at: -1 })
			.lean<TermsAcceptanceDoc[]>()
			.exec();
		return docs.map(toTerms);
	}
}
