import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	type AdminStoreLocationRow,
	type AdminStorePhoto,
	type AuditLog,
	type MediaAsset,
	StoreLocation,
	type StoreLocationOrderWrite,
	type StoreLocationSaveResult,
	type StoreLocationUpdateParsed,
	type StoreLocationWriteParsed,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type CashRepository,
	type MediaAssetRepository,
	type StoragePort,
	type StoreLocationRepository,
	type TransactionContext,
	type TransactionManagerPort,
	resolveImage,
	storeLocationGaps,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy, refuseOlderOrder } from '../common/coded-refusal';
import { LanguageStore } from '../languages/language-store';
import { STEPS_BY_HAND, TURNS_BY_HAND } from '../infra/steps-by-hand';
import {
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	STORAGE_PORT,
	STORE_LOCATION_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

/** The turn (`CashRepository.takeTurns`) each new store takes before it reads which place in the list is the last. */
const NEW_STORE_TURN = 'storeLocations';

/** Trimmed text per language, empty languages dropped. */
const clean = (values: Readonly<Record<string, string>>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(values)
			.map(([locale, value]) => [locale, value.trim().replace(/\s+/g, ' ')] as const)
			.filter(([, value]) => value.length > 0),
	);

/**
 * The super admin's Stores screen (Settings › Stores): add, edit, reorder, switch on and off,
 * delete. A store goes active only with every language complete and at least one open day; any
 * other save is kept as it is, so a store with unknown hours can wait switched off.
 */
@Injectable()
export class StoreLocationsAdminService {
	constructor(
		@Inject(STORE_LOCATION_REPOSITORY) private readonly stores: StoreLocationRepository,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: MediaAssetRepository,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		private readonly languages: LanguageStore,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'> = TURNS_BY_HAND,
	) {}

	async list(): Promise<AdminStoreLocationRow[]> {
		const stores = await this.stores.list();
		const assets = await this.assetMap(stores.flatMap((store) => store.photoAssetIds));
		return stores.map((store) => this.row(store, assets));
	}

	async detail(id: string): Promise<AdminStoreLocationRow> {
		const store = await this.require(id);
		return this.row(store, await this.assetMap(store.photoAssetIds));
	}

	create(body: StoreLocationWriteParsed, actor: string | null): Promise<StoreLocationSaveResult> {
		return this.write(`store_${randomUUID()}`, body, actor, async () => null);
	}

	/** A store just added, as its save answered: the second answer to it. `asked`: it was to go active at once. */
	async added(id: string, asked: boolean): Promise<StoreLocationSaveResult> {
		const store = stillThere(await this.stores.findById(id));
		return { id, active: store.active, gaps: asked ? storeLocationGaps(store, this.languages.shop()) : [] };
	}

	/** Saves the form, over the copy it was filled from: an older one is refused. */
	update(id: string, body: StoreLocationUpdateParsed, actor: string | null): Promise<StoreLocationSaveResult> {
		return this.write(id, body, actor, async (context) => {
			const current = await this.require(id, context);
			refuseOlderCopy(body.expectedUpdatedAt, current.updatedAt ?? null);
			return current;
		});
	}

	/** The list's switch. Switching on is refused, with the gaps, while anything is missing. */
	setActive(id: string, active: boolean, actor: string | null): Promise<StoreLocationSaveResult> {
		return this.transactions.withTransaction(async (context) => {
			const store = await this.require(id, context);
			const gaps = active ? storeLocationGaps(store, this.languages.shop()) : [];
			if (gaps.length) return { id, active: store.active, gaps };
			if (store.active !== active) {
				await this.stores.save({ ...store, active }, context);
				const action = active ? 'store_location.activate' : 'store_location.deactivate';
				await this.record(context, actor, action, id, {});
			}
			return { id, active, gaps: [] };
		});
	}

	/** The stores in the new order, as the drag-and-drop list sends it, over the order they stood in there. */
	async reorder({ ids, expectedIds }: StoreLocationOrderWrite, actor: string | null): Promise<void> {
		if (new Set(ids).size !== ids.length) throw new BadRequestException('Each store may appear once');
		await this.transactions.withTransaction(async (context) => {
			const stored = (await this.stores.list(context)).map((store) => store.id);
			if (ids.some((id) => !stored.includes(id)))
				throw new BadRequestException(
					codedRefusal('store_list_changed', 'Unknown store in the new order', 'ids'),
				);
			refuseOlderOrder(
				expectedIds,
				stored.filter((id) => ids.includes(id)),
			);
			// Stores the request left out keep their relative order after the ones it names.
			const order = [...ids, ...stored.filter((id) => !ids.includes(id))];
			await this.stores.setOrder(order, context);
			await this.record(context, actor, 'store_location.reorder', null, { ids: order });
		});
	}

	async remove(id: string, actor: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			await this.require(id, context);
			await this.stores.remove(id, context);
			await this.record(context, actor, 'store_location.delete', id, {});
		});
	}

	/** `over` reads the store that is written over, in the save's own step; null for a new one, which goes last. */
	private async write(
		id: string,
		body: StoreLocationWriteParsed,
		actor: string | null,
		over: (context: TransactionContext) => Promise<StoreLocation | null>,
	): Promise<StoreLocationSaveResult> {
		const name = clean(body.name);
		const address = clean(body.address);
		if (!name['en'])
			throw new BadRequestException(codedRefusal('english_name_needed', 'A name in English is required', 'name'));
		if (!address['en'])
			throw new BadRequestException(
				codedRefusal('english_address_needed', 'An address in English is required', 'address'),
			);
		await this.assertPhotos(body.photoAssetIds);
		const draft = StoreLocation.parse({
			id,
			name,
			address,
			landmark: clean(body.landmark),
			pinCode: body.pinCode,
			mapUrl: body.mapUrl,
			phone: body.phone,
			hours: body.hours,
			photoAssetIds: [...new Set(body.photoAssetIds)],
			// Only the store's own photos keep a stored version. The schema defaults the versions to {}.
			imageVersions: Object.fromEntries(
				Object.entries(body.imageVersions).filter(([assetId]) => body.photoAssetIds.includes(assetId)),
			),
			active: false,
		});
		const gaps = storeLocationGaps(draft, this.languages.shop());
		// Asked to be active but not ready: everything else is saved and the store stays off.
		const active = body.active && gaps.length === 0;
		await addingOnce(
			this.transactions,
			'storeLocation',
			async (context) => {
				const current = await over(context);
				const saved = {
					...draft,
					// A save that does not name the map position keeps the stored one.
					geo: body.geo === undefined ? (current?.geo ?? null) : body.geo,
					displayOrder: current ? current.displayOrder : await this.lastPlace(context),
					active,
				};
				await this.stores.save(saved, context);
				const action = current ? 'store_location.update' : 'store_location.create';
				await this.record(context, actor, action, id, { active });
			},
			() => ({ id }),
		);
		return { id, active, gaps: body.active ? gaps : [] };
	}

	/** The place after every store there is. New stores take turns, so two at the same moment don't get the same one. */
	private async lastPlace(context: TransactionContext): Promise<number> {
		await this.turns.takeTurns([NEW_STORE_TURN], null, context);
		return (await this.stores.list(context)).reduce((place, store) => Math.max(place, store.displayOrder + 1), 0);
	}

	private async assertPhotos(ids: readonly string[]): Promise<void> {
		if (!ids.length) return;
		const found = await this.assets.findManyByIds([...new Set(ids)]);
		const usable = new Set(
			found.filter((asset) => !asset.deletedAt && asset.kind === 'image').map((asset) => asset.id),
		);
		if (ids.some((id) => !usable.has(id)))
			throw new BadRequestException(
				codedRefusal('picked_picture_not_found', 'A chosen photo is not in the media library', 'photoAssetIds'),
			);
	}

	private async require(id: string, context?: TransactionContext): Promise<StoreLocation> {
		const store = await this.stores.findById(id, context);
		if (!store) throw new NotFoundException(codedRefusal('store_not_found', 'No such store', 'store'));
		return store;
	}

	private row(store: StoreLocation, assets: Map<string, MediaAsset>): AdminStoreLocationRow {
		return {
			store,
			photos: store.photoAssetIds
				.map((id) => this.photo(id, assets))
				.filter((photo): photo is AdminStorePhoto => !!photo),
			gaps: storeLocationGaps(store, this.languages.shop()),
		};
	}

	private photo(id: string, assets: Map<string, MediaAsset>): AdminStorePhoto | null {
		const asset = assets.get(id);
		if (!asset) return null;
		const resolved = resolveImage({
			asset,
			getUrl: (key) => this.storage.getUrl(key),
			locale: 'en',
			fallbackLocale: 'en',
			roles: ['store_photo'],
		});
		const sources = resolved?.roles['store_photo'] ?? [];
		const preview = sources.find((source) => source.width >= 400) ?? sources.at(-1);
		return { id: asset.id, url: preview?.url ?? '' };
	}

	private async assetMap(ids: readonly string[]): Promise<Map<string, MediaAsset>> {
		const wanted = [...new Set(ids)];
		if (!wanted.length) return new Map();
		return new Map((await this.assets.findManyByIds(wanted)).map((asset) => [asset.id, asset]));
	}

	/** The save's line in the edit log, in the save's own step. */
	private async record(
		context: TransactionContext,
		actorUserId: string | null,
		action: string,
		entityId: string | null,
		metadata: Record<string, unknown>,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'store_location',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
