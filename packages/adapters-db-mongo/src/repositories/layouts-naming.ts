import type { PageSection, PendingGoLive } from '@saha-textile/contracts';
import { showingNowOrLater, withLinkedBlocks } from '@saha-textile/core-domain';

import {
	BuilderPageModel,
	PageLayoutModel,
	PageLayoutRevisionModel,
	SavedBlockModel,
	type BuilderPageDoc,
	type LayoutRevisionDoc,
	type PageLayoutDoc,
	type SavedBlockDoc,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

type ProductRow = Extract<PageSection, { type: 'product_row' }>;

/** A layout with a product row that names some of the ids asked about. */
export interface LayoutNaming {
	id: string;
	name: string;
	pageType: string;
	ids: string[];
	/** False when only the draft names them: shoppers don't see it, and no schedule or waiting Go Live will show it. */
	shown: boolean;
}

/** The ids the product rows of one kind name. */
export const rowIds = (sections: readonly PageSection[], source: ProductRow['source']): string[] =>
	sections.flatMap((section) =>
		section.type === 'product_row' && section.source === source ? section.sourceIds : [],
	);

const isoEntry = (entry: BuilderPageDoc['schedule'][number]) => ({
	...entry,
	from: new Date(entry.from).toISOString(),
	until: entry.until ? new Date(entry.until).toISOString() : null,
});

/**
 * The layouts, by name, with a product row by one of these categories or tags, or of these picked products. A layout
 * counts with its draft (a linked section as its saved block stands now, which is what would go live), with what
 * shoppers see now or will see by the schedule, and with a Go Live that waits for pictures; what History alone still
 * holds does not. Joins the caller's transaction, so the reads follow one another: a session takes one at a time.
 */
export async function layoutsNaming(
	source: ProductRow['source'],
	ids: readonly string[],
	now: Date,
): Promise<LayoutNaming[]> {
	const asked = new Set(ids);
	if (!asked.size) return [];
	const session = sessionFrom();
	const pages = await BuilderPageModel.find({}, { schedule: 1, pending: 1 }, { session })
		.lean<Array<Pick<BuilderPageDoc, '_id' | 'schedule' | 'pending'>>>()
		.exec();
	const layouts = await PageLayoutModel.find({}, { name: 1, pageType: 1, draftRevisionId: 1 }, { session })
		.sort({ name: 1, _id: 1 })
		.lean<Array<Pick<PageLayoutDoc, '_id' | 'name' | 'pageType' | 'draftRevisionId'>>>()
		.exec();
	const blocks = await SavedBlockModel.find({}, { section: 1 }, { session })
		.lean<Array<Pick<SavedBlockDoc, '_id' | 'section'>>>()
		.exec();
	const linked = new Map(blocks.map((block) => [block._id, { section: block.section as PageSection }]));
	const drafts = new Set(layouts.flatMap((layout) => layout.draftRevisionId ?? []));
	const shown = new Set(
		pages.flatMap((page) => [
			...showingNowOrLater((page.schedule ?? []).map(isoEntry), now).map((entry) => entry.revisionId),
			...((page.pending ?? []) as PendingGoLive[]).flatMap(({ entry, handBack }) => [
				entry.revisionId,
				...(handBack ? [handBack.revisionId] : []),
			]),
		]),
	);
	const revisions = await PageLayoutRevisionModel.find(
		{ _id: { $in: [...new Set([...drafts, ...shown])] } },
		{ layoutId: 1, sections: 1 },
		{ session },
	)
		.lean<Array<Pick<LayoutRevisionDoc, '_id' | 'layoutId' | 'sections'>>>()
		.exec();
	const named = new Map<string, Set<string>>();
	const seen = new Set<string>();
	for (const { _id, layoutId, sections } of revisions) {
		const stored = sections as PageSection[];
		const asSeen = rowIds(shown.has(_id) ? stored : [], source).filter((id) => asked.has(id));
		const asDraft = rowIds(drafts.has(_id) ? withLinkedBlocks(stored, linked) : [], source);
		const found = [...asSeen, ...asDraft.filter((id) => asked.has(id))];
		if (asSeen.length) seen.add(layoutId);
		if (found.length) named.set(layoutId, new Set([...(named.get(layoutId) ?? []), ...found]));
	}
	return layouts.flatMap(({ _id, name, pageType }) => {
		const found = named.get(_id);
		return found ? [{ id: _id, name, pageType, ids: [...found], shown: seen.has(_id) }] : [];
	});
}
