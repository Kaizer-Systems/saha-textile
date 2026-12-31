import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { CategoryRepository, TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { CATEGORY_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';

/** What a save says when some of the categories it holds are gone; null when it is made all the same. */
type WhenGone = (gone: string[]) => Error | null;

/** The save itself. It is told which of the categories were gone. */
type HeldSave<T> = (gone: readonly string[], context?: TransactionContext) => Promise<T>;

/**
 * Saves whatever names categories (a coupon, a price zone, a rule set, a question, a search word) in one step with a
 * hold on them (`CategoryRepository.hold`), as a product's save does. Deleting one of them at the same moment meets the
 * hold, so whichever comes later runs again with what the other saved: the delete finds what names the category and is
 * refused, or this save finds the category gone. What holds a category is told in core's `category-uses.ts`.
 */
@Injectable()
export class PickedCategories {
	constructor(
		@Inject(CATEGORY_REPOSITORY) private readonly categories: Pick<CategoryRepository, 'hold'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/** Holds these categories and saves, in the running step or in one of its own. */
	holding<T>(ids: readonly string[], whenGone: WhenGone, save: HeldSave<T>): Promise<T> {
		return this.transactions.withTransaction(async (context) => {
			const there = await this.categories.hold(ids, context);
			const gone = [...new Set(ids)].filter((id) => !there.includes(id));
			const refusal = gone.length ? whenGone(gone) : null;
			if (refusal) throw refusal;
			return save(gone, context);
		});
	}
}

/** The categories a save comes to name: those that what it is saved over does not hold already. */
export const newlyNamed = (before: readonly string[], after: readonly string[]): string[] =>
	after.filter((id) => !before.includes(id));

/** A category somebody picked was deleted: said on the field that names it. */
export const pickedCategoryGone = (path: string): BadRequestException =>
	new BadRequestException(codedRefusal('picked_category_not_found', 'One of these categories was deleted', path));

/** The save with nothing to hold: a service made by hand, without a database behind it. */
export const HOLDING_NOTHING: Pick<PickedCategories, 'holding'> = { holding: (_ids, _whenGone, save) => save([]) };
