import {
	MongoSearchOutboxRepository,
	MongoStockMovement,
	MongoTransactionManager,
	connectMongo,
} from '@saha-textile/adapters-db-mongo';
import type { Order } from '@saha-textile/contracts';

import { OrderStock } from '../../src/admin-orders/order-stock';
import { FollowedStockMovement } from '../../src/infra/followed-stock-movement';

/**
 * One API copy, as a process of its own, that keeps an order's pieces and is killed right after the commit: SIGKILL, so
 * no callback, timer or shutdown hook of it ever runs. `set-stock-follows-orders-replica-set.test.ts` starts it with the
 * order as its argument.
 */
async function sellAndDie(order: Order): Promise<void> {
	await connectMongo();
	const transactions = new MongoTransactionManager();
	const movement = new FollowedStockMovement(
		new MongoStockMovement(),
		new MongoSearchOutboxRepository(),
		transactions,
	);
	const stock = new OrderStock(movement, {} as never, {} as never);
	await transactions.withTransaction((context) =>
		stock.reserve(order, order.lines, null, context, new Date().toISOString()),
	);
	process.kill(process.pid, 'SIGKILL');
}

void sellAndDie(JSON.parse(process.argv[2] as string) as Order);
