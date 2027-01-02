import { MongoCategoryRepository } from '@saha-textile/adapters-db-mongo';
import type { AdminCategoryWrite } from '@saha-textile/contracts';

import type { TaxonomyService } from '../src/catalog/taxonomy.service';
import { OWNER_ID } from './accuracy/boot';

/** Saves the form of a category as somebody does who has just opened it: over the newest copy. None to add one. */
export async function saveCategoryForm(taxonomy: TaxonomyService, id: string | null, body: AdminCategoryWrite) {
	if (id === null) return taxonomy.saveCategory(null, body, OWNER_ID);
	const expectedUpdatedAt = (await new MongoCategoryRepository().findById(id))?.updatedAt ?? null;
	return taxonomy.saveCategory(id, { ...body, expectedUpdatedAt }, OWNER_ID);
}
