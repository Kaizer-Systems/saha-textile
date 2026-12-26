import type { WrittenLanguageArea } from '@saha-textile/contracts';
import type { LanguageCoverageRepository } from '@saha-textile/core-domain';

/**
 * A list's narrowing to the items the shop shows that still lack one language's text (Settings ›
 * Languages, "Open" on a to-do line): the ids to keep, or nothing when the list is not filtered.
 */
export async function missingFilter(
	coverage: LanguageCoverageRepository | null,
	area: WrittenLanguageArea,
	code: string | undefined,
	/** Ids the list was asked for by name (`ids=…`): what is missing is looked for among them. */
	asked?: readonly string[],
): Promise<{ ids?: string[] }> {
	if (!code || !coverage) return asked ? { ids: [...asked] } : {};
	const missing = await coverage.missingIds(area, code);
	return { ids: asked ? missing.filter((id) => asked.includes(id)) : missing };
}
