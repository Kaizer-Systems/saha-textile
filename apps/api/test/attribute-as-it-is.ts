import type { AdminAttributeWrite } from '@saha-textile/contracts';

import type { TaxonomyService } from '../src/catalog/taxonomy.service';

/** Saves an attribute as its page does when it was opened a moment ago: with the copy the attribute has now. */
export async function saveAttributeAsItIs(taxonomy: TaxonomyService, body: AdminAttributeWrite, by: string) {
	const now = (await taxonomy.listAttributes()).find((row) => row.code === body.code);
	return taxonomy.saveAttribute({ ...body, expectedUpdatedAt: now?.updatedAt ?? null }, by);
}
