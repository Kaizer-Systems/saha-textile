import type {
	StockMovedQueue,
	StockMovementPort,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

/**
 * What follows a stock move is asked for with it. The product's search entry and the stock of every set (bundle)
 * holding it are copies of the figure that moves, and follow it by a queued refresh (`requestStockMoved`): the request
 * is written in the move's own transaction, so the two commit or fail together and a copy that stops right after the
 * commit loses nothing. The worker does the work (`composeBundleStockSync`).
 *
 * It is the outermost wrapper of every stock move, so no mover can miss it, nor has to remember it: orders, piece holds,
 * purchase entries and returns, customer returns, transfers, counts, adjustments and opening stock.
 */
export class FollowedStockMovement implements StockMovementPort {
	constructor(
		private readonly inner: StockMovementPort,
		private readonly queue: Pick<StockMovedQueue, 'requestStockMoved'>,
		private readonly transactions: TransactionManagerPort,
	) {}

	async move(input: Parameters<StockMovementPort['move']>[0], context?: TransactionContext) {
		const moved = await this.inner.move(input, context);
		await this.queue.requestStockMoved([input.productId], new Date(), context);
		return moved;
	}

	/** The figures and their request in one transaction; a move that lands meanwhile has the count made again. */
	recountOffWebsite(locationIds: readonly string[]) {
		return this.transactions.withTransaction(async (context) => {
			const counted = await this.inner.recountOffWebsite(locationIds);
			await this.queue.requestStockMoved(counted.productIds, new Date(), context);
			return counted;
		});
	}

	consumeLayer(layerId: string, quantity: number, context?: TransactionContext, on?: string | null): Promise<void> {
		return this.inner.consumeLayer(layerId, quantity, context, on);
	}

	locationStock(variantIds: readonly string[], context?: TransactionContext) {
		return this.inner.locationStock(variantIds, context);
	}

	reservedFor(referenceType: string, referenceId: string, context?: TransactionContext) {
		return this.inner.reservedFor(referenceType, referenceId, context);
	}

	placeUnlocatedStock(locationId: string) {
		return this.inner.placeUnlocatedStock(locationId);
	}
}
