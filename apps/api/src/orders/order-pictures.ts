import { Inject, Injectable } from '@nestjs/common';
import type { MediaAsset, Order, OrderLine } from '@saha-textile/contracts';
import { type MediaAssetRepository, resolveImage, type StoragePort } from '@saha-textile/core-domain';

import { MEDIA_ASSET_REPOSITORY, STORAGE_PORT } from '../infra/tokens';
import { StorageNotConfiguredError } from '../infra/unconfigured-storage.adapter';

/**
 * An order with its pictures where they lie today. A line keeps its photo's id and the address the photo had when the
 * line was sold; somebody who replaces the photo ends that address seven days later, and the id stays. So whoever shows
 * an order asks here first. An address that is still one of the photo's files stays as it is, and so does the address of
 * a line without an id, of a photo that is gone, and of every line on a server without object storage. What is given
 * back is for showing only and never saved: the order itself stays as it was sold.
 */
@Injectable()
export class OrderPictures {
	constructor(
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly media: Pick<MediaAssetRepository, 'findManyByIds'>,
		@Inject(STORAGE_PORT) private readonly storage: Pick<StoragePort, 'getUrl'>,
	) {}

	async today(order: Order): Promise<Order> {
		return (await this.todayOf([order]))[0] as Order;
	}

	async todayOf(orders: readonly Order[]): Promise<Order[]> {
		const ids = new Set(orders.flatMap((order) => order.lines.flatMap((line) => line.imageAssetId ?? [])));
		if (!ids.size) return [...orders];
		const photos = new Map((await this.media.findManyByIds([...ids])).map((photo) => [photo.id, photo]));
		try {
			return orders.map((order) => ({
				...order,
				lines: order.lines.map((line) => this.shown(line, photos.get(line.imageAssetId ?? ''))),
			}));
		} catch (error) {
			// An order is shown, and its emails go, also where object storage is not set up.
			if (error instanceof StorageNotConfiguredError) return [...orders];
			throw error;
		}
	}

	private shown(line: OrderLine, photo: MediaAsset | undefined): OrderLine {
		const getUrl = (key: string) => this.storage.getUrl(key);
		if (!photo || photo.derivatives.some((file) => getUrl(file.storageKey) === line.imageUrl)) return line;
		const card = resolveImage({ asset: photo, getUrl, locale: 'en', fallbackLocale: 'en', roles: ['card'] });
		const address = card?.roles['card']?.[0]?.url;
		return address ? { ...line, imageUrl: address } : line;
	}
}
