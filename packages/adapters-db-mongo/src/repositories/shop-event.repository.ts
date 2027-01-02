import { type LaunchReport, ShopEvent } from '@saha-textile/contracts';
import type { Paginated, ShopEventFilter, ShopEventRepository } from '@saha-textile/core-domain';

import { ShopEventModel, type ShopEventDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

const iso = (value: Date | null | undefined): string | null => (value ? new Date(value).toISOString() : null);
const date = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);

const toEvent = (doc: ShopEventDoc): ShopEvent =>
	ShopEvent.parse({
		id: doc._id,
		type: doc.type,
		name: doc.name,
		title: doc.title ?? {},
		message: doc.message ?? {},
		startsAt: iso(doc.startsAt),
		endsAt: iso(doc.endsAt),
		linkHref: doc.linkHref ?? null,
		showCountdown: doc.showCountdown ?? true,
		showPopup: doc.showPopup ?? true,
		popupAssetIds: doc.popupAssetIds?.length ? doc.popupAssetIds : doc.popupAssetId ? [doc.popupAssetId] : [],
		imageVersions: doc.imageVersions ?? {},
		popupImageSide: doc.popupImageSide ?? 'right',
		nowLiveDays: doc.nowLiveDays ?? 3,
		launch: doc.launch ?? {},
		sale: doc.sale ?? {},
		status: doc.status,
		publishedAt: iso(doc.publishedAt),
		startedAt: iso(doc.startedAt),
		endedAt: iso(doc.endedAt),
		cancelledAt: iso(doc.cancelledAt),
		messageQueuedAt: iso(doc.messageQueuedAt),
		messageSentAt: iso(doc.messageSentAt),
		launchList: doc.launchList ?? null,
		launchReport: doc.launchReport ?? null,
		saleRecord: doc.saleRecord ?? null,
		revision: doc.revision ?? 0,
		createdAt: iso(doc.createdAt) ?? undefined,
		updatedAt: iso(doc.updatedAt) ?? undefined,
	});

const DATE_FIELDS = [
	'startsAt',
	'endsAt',
	'publishedAt',
	'startedAt',
	'endedAt',
	'cancelledAt',
	'messageQueuedAt',
	'messageSentAt',
] as const;

/** The event's own fields as stored: dates as dates; the id, the revision and the timestamps are kept apart. */
function toDoc(event: Partial<ShopEvent>): Record<string, unknown> {
	const { id: _id, revision: _revision, createdAt: _created, updatedAt: _updated, ...rest } = event;
	const doc: Record<string, unknown> = { ...rest };
	for (const field of DATE_FIELDS) if (field in event) doc[field] = date(event[field]);
	return doc;
}

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class MongoShopEventRepository implements ShopEventRepository {
	async findById(id: string): Promise<ShopEvent | null> {
		const doc = await ShopEventModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<ShopEventDoc>()
			.exec();
		return doc ? toEvent(doc) : null;
	}

	async list(filter: ShopEventFilter): Promise<Paginated<ShopEvent>> {
		const query: Record<string, unknown> = {};
		if (filter.type) query.type = filter.type;
		if (filter.status) query.status = filter.status;
		if (filter.ids) query._id = { $in: [...filter.ids] };
		const words = (filter.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
		if (words.length) {
			query.$and = words.map((word) => {
				const pattern = new RegExp(escapeRegex(word), 'i');
				return { $or: [{ name: pattern }, { 'title.en': pattern }] };
			});
		}
		const [docs, total] = await Promise.all([
			ShopEventModel.find(query)
				.sort(
					filter.sort
						? { [filter.sort]: filter.direction === 'asc' ? 1 : -1, createdAt: -1, _id: 1 }
						: { startsAt: -1, createdAt: -1, _id: 1 },
				)
				.skip((filter.page - 1) * filter.pageSize)
				.limit(filter.pageSize)
				.lean<ShopEventDoc[]>()
				.exec(),
			ShopEventModel.countDocuments(query).exec(),
		]);
		return { items: docs.map(toEvent), total, page: filter.page, pageSize: filter.pageSize };
	}

	async listPublished(): Promise<ShopEvent[]> {
		const docs = await ShopEventModel.find({ status: { $in: ['scheduled', 'live'] } })
			.sort({ startsAt: 1, _id: 1 })
			.lean<ShopEventDoc[]>()
			.exec();
		return docs.map(toEvent);
	}

	async create(event: ShopEvent): Promise<ShopEvent> {
		// Joins the caller's transaction: an event that names tags is written with the tags held.
		const doc = new ShopEventModel({ ...toDoc(event), _id: event.id });
		await doc.save({ session: sessionFrom() });
		return toEvent(doc.toObject<ShopEventDoc>());
	}

	async transition(
		id: string,
		from: ShopEvent['status'] | readonly ShopEvent['status'][],
		patch: Partial<ShopEvent>,
		revision?: number,
	): Promise<ShopEvent | null> {
		const doc = await ShopEventModel.findOneAndUpdate(
			{
				_id: id,
				status: { $in: typeof from === 'string' ? [from] : [...from] },
				// An event made before changes were counted has no revision stored: null finds it.
				...(revision === undefined ? {} : { revision: revision === 0 ? { $in: [0, null] } : revision }),
			},
			{
				$set: toDoc(patch),
				$inc: { revision: 1 },
				// The single picture of before 2026-11-10 lives in the list once the list is saved.
				...(patch.popupAssetIds ? { $unset: { popupAssetId: '' } } : {}),
			},
			{ new: true, session: sessionFrom() },
		)
			.lean<ShopEventDoc>()
			.exec();
		return doc ? toEvent(doc) : null;
	}

	async markMessageSent(id: string, at: string): Promise<void> {
		await ShopEventModel.updateOne(
			{ _id: id, messageSentAt: null },
			{ $set: { messageSentAt: new Date(at) } },
			{ session: sessionFrom() },
		).exec();
	}

	async noteLaunched(id: string, productId: string): Promise<boolean> {
		const noted = await ShopEventModel.updateOne(
			{
				_id: id,
				status: 'live',
				launchReport: null,
				'launchList.productIds': productId,
				'launchList.liveProductIds': { $ne: productId },
			},
			{ $push: { 'launchList.liveProductIds': productId } },
			{ session: sessionFrom() },
		).exec();
		return noted.matchedCount === 1;
	}

	async noteLaunch(id: string, report: LaunchReport): Promise<boolean> {
		const noted = await ShopEventModel.updateOne(
			{ _id: id, launchReport: null },
			{ $set: { launchReport: report } },
			{ session: sessionFrom() },
		).exec();
		return noted.matchedCount === 1;
	}

	async remove(id: string): Promise<boolean> {
		const options = { session: sessionFrom() };
		return (await ShopEventModel.deleteOne({ _id: id, status: 'draft' }, options).exec()).deletedCount === 1;
	}

	async setPreview(id: string, tokenHash: string, expiresAt: string): Promise<void> {
		await ShopEventModel.updateOne(
			{ _id: id },
			{ $set: { previewTokenHash: tokenHash, previewExpiresAt: new Date(expiresAt) } },
		).exec();
	}

	async findByPreview(tokenHash: string, now: string): Promise<ShopEvent | null> {
		const doc = await ShopEventModel.findOne({
			previewTokenHash: tokenHash,
			previewExpiresAt: { $gt: new Date(now) },
		})
			.lean<ShopEventDoc>()
			.exec();
		return doc ? toEvent(doc) : null;
	}
}
