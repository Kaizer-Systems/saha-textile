import { CompanyProfile, FeatureSwitches, GstRegistration } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	StaleVersionError,
	type TransactionContext,
	withDetailsOf,
} from '@saha-textile/core-domain';

import { CompanyProfileModel, FeatureSwitchesModel, GstRegistrationModel } from '../models/company.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const strip = (doc: AggregateDoc): Record<string, unknown> => {
	const { _id, ...rest } = doc;
	void _id;
	return rest;
};

/** The profile with the names that hold today: a name written down for a later day takes over by itself. */
const profileOf = (doc: AggregateDoc): CompanyProfile => {
	const profile = CompanyProfile.parse(strip(doc));
	return withDetailsOf(profile, profile.names, new Date());
};
/** A registration, read the same way. */
const registrationOf = (doc: AggregateDoc): GstRegistration => {
	const registration = GstRegistration.parse({ ...strip(doc), id: doc._id });
	return withDetailsOf(registration, registration.names, new Date());
};

/**
 * Writes only over the copy the editor read (the Shop details pattern). A first save (expected
 * null) inserts; a second first-save hits the existing `_id` and is refused the same way.
 */
async function guardedSave(
	model: typeof CompanyProfileModel,
	id: string,
	entity: string,
	doc: Record<string, unknown>,
	expectedUpdatedAt: string | null,
	current: () => Promise<{ updatedAt: string | null; updatedBy?: string | null } | null>,
	context?: TransactionContext,
): Promise<void> {
	try {
		const result = await model
			.updateOne(
				{ _id: id, updatedAt: expectedUpdatedAt },
				{ $set: doc },
				{ upsert: expectedUpdatedAt === null, session: sessionFrom(context) },
			)
			.exec();
		if (result.matchedCount === 1 || result.upsertedCount === 1) return;
	} catch (error) {
		if ((error as { code?: number }).code !== 11000) throw error;
	}
	const now = await current();
	throw new StaleVersionError(entity, id, {
		version: 0,
		updatedAt: now?.updatedAt ?? '',
		updatedBy: now?.updatedBy ?? null,
	});
}

/** The step a read belongs to; without one it reads what is saved now. */
const within = (context?: TransactionContext) => (context && sessionFrom(context)) ?? null;

export class MongoCompanyRepository implements CompanyRepository {
	async getProfile(context?: TransactionContext): Promise<CompanyProfile | null> {
		const doc = await CompanyProfileModel.findById('company').session(within(context)).lean<AggregateDoc>().exec();
		return doc ? profileOf(doc) : null;
	}

	saveProfile(
		profile: CompanyProfile,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		return guardedSave(
			CompanyProfileModel,
			'company',
			'company_profile',
			profile,
			expectedUpdatedAt,
			() => this.getProfile(),
			context,
		);
	}

	async listRegistrations(): Promise<GstRegistration[]> {
		const docs = await GstRegistrationModel.find({}).sort({ stateCode: 1, gstin: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(registrationOf);
	}

	async getRegistration(id: string, context?: TransactionContext): Promise<GstRegistration | null> {
		const doc = await GstRegistrationModel.findById(id).session(within(context)).lean<AggregateDoc>().exec();
		return doc ? registrationOf(doc) : null;
	}

	async findRegistrationByGstin(gstin: string): Promise<GstRegistration | null> {
		const doc = await GstRegistrationModel.findOne({ gstin }).lean<AggregateDoc>().exec();
		return doc ? registrationOf(doc) : null;
	}

	saveRegistration(
		registration: GstRegistration,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const { id, ...rest } = registration;
		return guardedSave(
			GstRegistrationModel,
			id,
			'gst_registration',
			rest,
			expectedUpdatedAt,
			() => this.getRegistration(id),
			context,
		);
	}

	async getFeatures(): Promise<FeatureSwitches | null> {
		const doc = await FeatureSwitchesModel.findById('features').lean<AggregateDoc>().exec();
		return doc ? FeatureSwitches.parse(strip(doc)) : null;
	}

	saveFeatures(
		features: FeatureSwitches,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		return guardedSave(
			FeatureSwitchesModel,
			'features',
			'feature_switches',
			features,
			expectedUpdatedAt,
			() => this.getFeatures(),
			context,
		);
	}
}
