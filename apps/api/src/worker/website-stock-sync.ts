import {
	MongoLocationRepository,
	MongoSearchOutboxRepository,
	MongoStockMovement,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { offWebsiteLocations } from '@saha-textile/core-domain';

import { FollowedStockMovement } from '../infra/followed-stock-movement';

/**
 * The worker's half of a location that starts or stops selling on the website: while a save has asked for it
 * (`WebsiteStockQueue`), every variant's stock kept off the website is worked out again, the changed products are asked
 * for with it (search entries, sets), and the request ends, unless a newer save replaced it. The locations are read after
 * the requests, so the count holds every save it ends. Working it out again gives the same figures, so a pass repeated,
 * or run by two copies, ends the same. Answers how many locations had asked.
 */
export function composeWebsiteStockSync(): () => Promise<number> {
	const locations = new MongoLocationRepository();
	const movement = new FollowedStockMovement(
		new MongoStockMovement(),
		new MongoSearchOutboxRepository(),
		new MongoTransactionManager(),
	);
	return async () => {
		const asked = await locations.websiteRecounts();
		if (!asked.length) return 0;
		await movement.recountOffWebsite(offWebsiteLocations(await locations.list()));
		for (const recount of asked) await locations.endWebsiteRecount(recount);
		return asked.length;
	};
}
