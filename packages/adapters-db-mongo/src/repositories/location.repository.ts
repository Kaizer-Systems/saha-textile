import { randomUUID } from 'node:crypto';

import { Location, AdminUserLocations, type LocationPlace } from '@saha-textile/contracts';
import {
	type DetailMoment,
	detailFields,
	detailOn,
	istDay,
	type LocationRepository,
	StaleVersionError,
	type TransactionContext,
	type WebsiteStockQueue,
	type WebsiteStockRecount,
	withDetailsOf,
} from '@saha-textile/core-domain';

import { LocationModel, AdminUserLocationsModel, LocationVersionModel } from '../models/locations.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

const strip = (doc: AggregateDoc): Record<string, unknown> => {
	const { _id, ...rest } = doc;
	void _id;
	return rest;
};

/** A location with the name, address and registration that hold today: a move written down for a later day takes over by itself. */
const locationOf = (doc: AggregateDoc): Location => {
	const location = Location.parse({ ...strip(doc), id: doc._id });
	return withDetailsOf(location, location.places, new Date());
};

/** What a read that only names locations asks for, and the name each has today. */
export const LOCATION_NAME_FIELDS = { name: 1, shortCode: 1, places: 1 } as const;
export type NamedLocation = { _id: string; name?: string; shortCode: string; places?: LocationPlace[] };
export const nameOfLocation = (location: NamedLocation): string => {
	const { name, shortCode } = withDetailsOf(location, location.places, new Date());
	return name ?? shortCode;
};

export class MongoLocationRepository implements LocationRepository, WebsiteStockQueue {
	async list(context?: TransactionContext): Promise<Location[]> {
		const docs = await LocationModel.find({})
			.sort({ active: -1, name: 1 })
			.session(within(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(locationOf);
	}

	async get(id: string, context?: TransactionContext): Promise<Location | null> {
		const doc = await LocationModel.findById(id)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? locationOf(doc) : null;
	}

	async save(
		location: Location,
		expectedUpdatedAt: string | null,
		options: { recountWebsiteStock?: boolean } = {},
		context?: TransactionContext,
	): Promise<void> {
		const { id, ...rest } = location;
		const session = within(context);
		try {
			if (expectedUpdatedAt === null) {
				await LocationModel.create([{ _id: id, ...rest }], { session });
				await this.keepVersion(location, session);
				return;
			}
			const result = await LocationModel.updateOne(
				{ _id: id, updatedAt: expectedUpdatedAt },
				{ $set: { ...rest, ...(options.recountWebsiteStock ? { websiteRecount: randomUUID() } : {}) } },
				{ session },
			).exec();
			if (result.matchedCount === 1) {
				await this.keepVersion(location, session);
				return;
			}
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
			if ((error as { keyPattern?: Record<string, unknown> }).keyPattern?.['shortCode'])
				throw new Error('short_code_taken', { cause: error });
		}
		const now = await this.get(id);
		throw new StaleVersionError('location', id, {
			version: 0,
			updatedAt: now?.updatedAt ?? '',
			updatedBy: now?.updatedBy ?? null,
		});
	}

	async websiteRecounts(): Promise<WebsiteStockRecount[]> {
		const docs = await LocationModel.find({ websiteRecount: { $type: 'string' } })
			.select('websiteRecount')
			.lean<Array<{ _id: string; websiteRecount: string }>>()
			.exec();
		return docs.map((doc) => ({ locationId: doc._id, mark: doc.websiteRecount }));
	}

	async endWebsiteRecount({ locationId, mark }: WebsiteStockRecount): Promise<void> {
		await LocationModel.updateOne(
			{ _id: locationId, websiteRecount: mark },
			{ $unset: { websiteRecount: true } },
		).exec();
	}

	async adminUserLocations(userId: string, context?: TransactionContext): Promise<AdminUserLocations | null> {
		const doc = await AdminUserLocationsModel.findById(userId)
			.session(within(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? AdminUserLocations.parse({ ...strip(doc), userId: doc._id }) : null;
	}

	async saveAdminUserLocations(value: AdminUserLocations): Promise<void> {
		const { userId, ...rest } = value;
		await AdminUserLocationsModel.updateOne({ _id: userId }, { $set: rest }, { upsert: true }).exec();
	}

	/** Only the fields named: the pill's choice and anything else on the record stay as they are. */
	async saveAdminUserPlaces(
		userId: string,
		places: Pick<
			AdminUserLocations,
			'worksAt' | 'looksAt' | 'homeLocationId' | 'everyPlace' | 'maySeeAll' | 'maySwitch' | 'updatedAt'
		>,
		options: { resetChip: boolean },
		context?: TransactionContext,
	): Promise<void> {
		await AdminUserLocationsModel.updateOne(
			{ _id: userId },
			{
				$set: {
					worksAt: places.worksAt,
					looksAt: places.looksAt,
					homeLocationId: places.homeLocationId,
					everyPlace: places.everyPlace,
					maySeeAll: places.maySeeAll,
					maySwitch: places.maySwitch,
					updatedAt: places.updatedAt,
					...(options.resetChip ? { currentLocationId: null } : {}),
				},
			},
			{ upsert: true, session: within(context) },
		).exec();
	}

	/** One field. A person with no places record yet gets one holding only the choice. */
	async setChip(userId: string, currentLocationId: string | null, at: string): Promise<void> {
		await AdminUserLocationsModel.updateOne(
			{ _id: userId },
			{ $set: { currentLocationId, updatedAt: at } },
			{ upsert: true },
		).exec();
	}

	/** §9b: this save as a version, from its `updatedAt` (saving the same moment twice keeps one). */
	private async keepVersion(location: Location, session: ReturnType<typeof within>): Promise<void> {
		const { id, ...rest } = location;
		await LocationVersionModel.updateOne(
			{ _id: `${id}@${location.updatedAt}` },
			{ $set: { ...rest, locationId: id, from: location.updatedAt } },
			{ upsert: true, session },
		).exec();
	}

	async versionAt(
		id: string,
		at: string,
		when: DetailMoment = { day: istDay(at), known: at },
	): Promise<Location | null> {
		const [doc, live] = await Promise.all([
			LocationVersionModel.findOne({ locationId: id, from: { $lte: at } })
				.sort({ from: -1 })
				.lean<AggregateDoc>()
				.exec(),
			this.get(id),
		]);
		const { locationId: _l, from: _f, ...rest } = doc ? strip(doc) : {};
		const version = doc ? Location.parse({ ...rest, id }) : null;
		const place = detailOn(live?.places ?? [], when);
		// Before the first change of its place was written down, the versions alone say where it stood.
		const unknown = place?.kind === 'first' && place.recordedAt > when.known;
		if (!live || !place || (version && unknown)) return version;
		return { ...(version ?? live), ...detailFields(place) };
	}

	async allAdminUserLocations(): Promise<AdminUserLocations[]> {
		const docs = await AdminUserLocationsModel.find({}).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => AdminUserLocations.parse({ ...strip(doc), userId: doc._id }));
	}
}
