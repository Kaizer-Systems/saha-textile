import {
	MongoAttributeChangeRepository,
	MongoAttributeDefinitionRepository,
	MongoProductRepository,
	MongoSearchOutboxRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { type AttributeFollowResult, followAttributeChanges, type TransactionContext } from '@saha-textile/core-domain';

/**
 * The worker's half of an attribute's save: the products that offer it take its names, and what was corrected of its
 * values, a few hundred in one step (`followAttributeChanges`). The save has written down that they have to, so a worker
 * that stops leaves the rest to the next pass, and two passes at once share them out. Answers how many were written.
 */
export function composeAttributeFollow(now: () => Date): () => Promise<AttributeFollowResult> {
	const outbox = new MongoSearchOutboxRepository();
	const transactions = new MongoTransactionManager();
	const deps = {
		changes: new MongoAttributeChangeRepository(),
		attributes: new MongoAttributeDefinitionRepository(),
		products: new MongoProductRepository(),
		inStep: <T>(work: (context?: TransactionContext) => Promise<T>) => transactions.withTransaction(work),
		askForSearch: (productIds: readonly string[]) => outbox.request(productIds, now()),
		now,
	};
	return () => followAttributeChanges(deps);
}
