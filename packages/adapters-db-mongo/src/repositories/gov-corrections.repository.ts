import { GovCorrection, type GovCorrectionListFilter } from '@saha-textile/contracts';
import type { GovCorrectionPage, GovCorrectionRepository, TransactionContext } from '@saha-textile/core-domain';

import { GovCorrectionModel } from '../models/gov-corrections.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const correctionOf = (doc: AggregateDoc): GovCorrection => {
	const { _id, ...rest } = doc;
	return GovCorrection.parse({ ...rest, id: _id });
};
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const duplicate = (error: unknown): never => {
	if ((error as { code?: number }).code === 11000) throw new Error('duplicate_gov_correction', { cause: error });
	throw error;
};

/** The list's chips: Open holds open, correction filed and paid. */
const CHIPS: Record<GovCorrectionListFilter, Record<string, unknown>> = {
	all: {},
	open: { status: { $in: ['open', 'correction_filed', 'paid'] } },
	under_appeal: { status: 'under_appeal' },
	closed: { status: 'closed' },
};

/** Accounts › Government corrections (E7): the register, one document per correction. */
export class MongoGovCorrectionRepository implements GovCorrectionRepository {
	async get(id: string, context?: TransactionContext): Promise<GovCorrection | null> {
		const doc = await GovCorrectionModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? correctionOf(doc) : null;
	}

	async insert(correction: GovCorrection, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = correction;
		await GovCorrectionModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) }).catch(duplicate);
	}

	async save(
		correction: GovCorrection,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<GovCorrection> {
		const next = { ...correction, version: expectedVersion + 1 };
		const { id, ...rest } = next;
		const result = await GovCorrectionModel.replaceOne(
			{ _id: id, version: expectedVersion },
			{ _id: id, ...rest },
			{ session: sessionFrom(context) },
		).exec();
		if (result.matchedCount !== 1) throw new Error('gov_correction_changed');
		return next;
	}

	async list(query: {
		filter: GovCorrectionListFilter;
		search: string;
		page: number;
		pageSize: number;
		locationIds?: readonly string[] | null;
	}): Promise<GovCorrectionPage> {
		const base: Record<string, unknown> = {};
		// Every location, or exactly these: an empty list matches nothing.
		if (query.locationIds) base['locationId'] = { $in: [...query.locationIds] };
		if (query.search) {
			const re = new RegExp(escapeRegex(query.search), 'i');
			base['$or'] = [{ number: re }, { whatWasWrong: re }, { 'order.reference': re }];
		}
		const filter = { ...base, ...CHIPS[query.filter] };
		const keys = Object.keys(CHIPS) as GovCorrectionListFilter[];
		const [docs, total, ...counts] = await Promise.all([
			GovCorrectionModel.find(filter)
				.setOptions({ strictQuery: false })
				.sort({ number: 1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			GovCorrectionModel.countDocuments(filter).setOptions({ strictQuery: false }).exec(),
			...keys.map((key) =>
				GovCorrectionModel.countDocuments({ ...base, ...CHIPS[key] })
					.setOptions({ strictQuery: false })
					.exec(),
			),
		]);
		return {
			items: docs.map(correctionOf),
			total,
			counts: Object.fromEntries(keys.map((key, at) => [key, counts[at]])) as Record<
				GovCorrectionListFilter,
				number
			>,
		};
	}

	async forStatements(): Promise<GovCorrection[]> {
		const docs = await GovCorrectionModel.find({
			$or: [{ appeal: { $ne: null } }, { 'payments.0': { $exists: true } }, { decision: { $ne: null } }],
		})
			.setOptions({ strictQuery: false })
			.sort({ number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(correctionOf);
	}
}
