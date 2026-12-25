import { mainCategoryId } from '@saha-textile/contracts';

import { OrderModel } from '../models/order.model';
import { ProductModel } from '../models/product.model';

interface BillLine {
	productId?: string;
	categoryIds?: string[] | null;
}

interface Bill {
	_id: string;
	lines?: BillLine[];
}

/** A line whose categories were never filled: an empty list, as the counter first wrote it, or none at all. */
const EMPTY = { $in: [[], null] };

/**
 * Migration 0071 (24 Dec 2026). A counter bill's lines carry the categories of their products (`categoryIds`, and the
 * first of them as `mainCategoryId`), which reports by kind of product and a commission rule on a category read. The
 * counter first wrote every line with an empty list, so the bills made before lines were given their categories count
 * under no kind at all.
 *
 * This step gives each such line the categories its product has today. Copied values, and how they follow their
 * source: a line keeps the categories of its sale day on purpose, as a shop order's lines do; for these older bills
 * the sale day's were never kept, so the product's of the day this step runs are the nearest that is known, and from
 * then on they stay as written. Only those two fields of those lines are filled: no price, quantity, tax, total,
 * status, invoice, voucher or history changes, and the order's revision is left alone (a save made by the app from a
 * copy read just before would put the empty lists back; the next run fills them again).
 *
 * Safe to run twice, and by two runners at once: the update names the line by its product and writes only where the
 * list is still empty, so a line filled meanwhile, here or by the app, is left as it is and not counted, and a bill
 * with none left to fill is not written to (its `updatedAt` stays; that of a bill filled here moves, as on any write).
 * A line whose product is gone or has no category stays empty and is counted.
 */
export async function fillCounterBillLineCategories(): Promise<string> {
	const categoriesOf = new Map<string, string[]>();
	const read = async (productId: string): Promise<string[]> => {
		const known = categoriesOf.get(productId);
		if (known) return known;
		const product = await ProductModel.findOne({ _id: productId })
			.select({ categoryIds: 1 })
			.lean<{ categoryIds?: string[] }>()
			.exec();
		const found = product?.categoryIds ?? [];
		categoriesOf.set(productId, found);
		return found;
	};
	let bills = 0;
	let lines = 0;
	let left = 0;
	const cursor = OrderModel.find({ channel: 'counter' }).select({ lines: 1 }).sort({ _id: 1 }).lean<Bill>().cursor();
	for await (const bill of cursor) {
		const empty = (bill.lines ?? []).filter((line) => !line.categoryIds?.length && !!line.productId);
		let filled = 0;
		for (const productId of new Set(empty.map((line) => line.productId as string))) {
			const categoryIds = await read(productId);
			const ofProduct = (line: BillLine) => line.productId === productId && !line.categoryIds?.length;
			if (!categoryIds.length) {
				left += empty.filter(ofProduct).length;
				continue;
			}
			// The bill as it was just before the write: only what was still empty then was filled here.
			const before = await OrderModel.findOneAndUpdate(
				{ _id: bill._id, lines: { $elemMatch: { productId, categoryIds: EMPTY } } },
				{
					$set: {
						'lines.$[line].categoryIds': categoryIds,
						'lines.$[line].mainCategoryId': mainCategoryId(categoryIds),
					},
				},
				{
					arrayFilters: [{ 'line.productId': productId, 'line.categoryIds': EMPTY }],
					returnDocument: 'before',
					projection: { lines: 1 },
				},
			)
				.lean<{ lines: BillLine[] }>()
				.exec();
			filled += (before?.lines ?? []).filter(ofProduct).length;
		}
		if (filled) bills += 1;
		lines += filled;
	}
	const kept = left
		? `; ${left} ${left === 1 ? 'line' : 'lines'} stayed without a category (the product is gone or has none)`
		: '';
	return lines
		? `${lines} ${lines === 1 ? 'line' : 'lines'} on ${bills} counter ${bills === 1 ? 'bill' : 'bills'} got the categories of their products${kept}`
		: `every counter bill's lines have their products' categories${kept}`;
}
