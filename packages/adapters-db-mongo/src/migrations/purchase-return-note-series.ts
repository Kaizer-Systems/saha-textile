import { DEFAULT_DOCUMENT_NUMBERING, DocumentNumberingSettings } from '@saha-textile/contracts';
import { COMPANY_NUMBER_SCOPE, DOCUMENT_SPECS } from '@saha-textile/core-domain';

import { SiteSettingModel } from '../models/index';
import { DocumentFormatModel, PurchaseReturnModel, SequenceModel } from '../models/purchasing.model';
import { counterId } from '../repositories/purchasing.repository';

/**
 * Migration 0048 (numbering review, 23 Dec 2026, chunk N3; owner: "Their own series"). A purchase return is sent on
 * its own paper, the Purchase return note, numbered in its own PR series which the company counts; until now it took
 * a number of the Debit note series and printed on the Debit note format. This step brings what is already saved in
 * line:
 *
 * 1. Every return already sent is marked as issued on the Debit note paper (`paper: 'debitNote'`), so it keeps its DN
 *    number and its Debit note print for ever. Copied value: kept as issued on purpose; no number, date or amount of a
 *    sent return is touched.
 * 2. Every saved Purchase return note format gains what the note needs for the supplier to raise their credit note
 *    and what the return printed on the Debit note format: the supplier's bill and its date, and each line's HSN,
 *    taxable value, GST rate and tax. No return has ever printed on this format, so no printed paper changes. The
 *    fields take the order of the format's spec; a field a format already has is left where it is.
 * 3. The PR series still holding the first table's four digits, with no number issued, takes six, like every other
 *    series. A format someone chose, or a series that has issued, is kept.
 *
 * Safe to run twice: a return that says its paper, a format that has the fields and a series on six digits are left
 * alone.
 */

/** The blocks of the note that gained fields, with the fields each gained. */
const GAINED: ReadonlyArray<{ type: 'facts' | 'table'; fields: readonly string[] }> = [
	{ type: 'facts', fields: ['billNo', 'billDate'] },
	{ type: 'table', fields: ['hsn', 'taxable', 'gstRate', 'tax'] },
];

/**
 * A block's fields with the gained ones added, in the order the format's spec prints them; null when it has them all.
 * A field the spec does not name (none today) keeps its place at the end.
 */
export function withGainedFields(
	specFields: readonly string[],
	fields: readonly string[],
	gained: readonly string[],
): string[] | null {
	if (gained.every((field) => fields.includes(field))) return null;
	const wanted = new Set([...fields, ...gained]);
	return [
		...specFields.filter((field) => wanted.has(field)),
		...fields.filter((field) => !specFields.includes(field)),
	];
}

export async function givePurchaseReturnsTheirOwnSeries(): Promise<string> {
	// 1. Returns sent before the PR series: issued on the Debit note paper.
	const marked = (
		await PurchaseReturnModel.collection.updateMany(
			{ number: { $type: 'string' }, paper: { $exists: false } },
			{ $set: { paper: 'debitNote' } },
		)
	).modifiedCount;

	// 2. Saved formats of the note gain the supplier's bill and the tax columns.
	const formats = await DocumentFormatModel.find({ doc: 'purchaseReturnNote' })
		.lean<Array<{ _id: string; blocks?: Array<{ type: string; fields?: string[] }> }>>()
		.exec();
	let widened = 0;
	for (const format of formats) {
		let changed = false;
		for (const gain of GAINED) {
			const block = format.blocks?.find((item) => item.type === gain.type);
			const spec = DOCUMENT_SPECS.purchaseReturnNote.blocks.find((item) => item.type === gain.type);
			if (!block || !spec) continue;
			const before = block.fields ?? [];
			const after = withGainedFields(spec.fields, before, gain.fields);
			if (!after) continue;
			// Only over the fields read: a format someone saves at the same moment keeps their save.
			const result = await DocumentFormatModel.collection.updateOne(
				{
					_id: format._id as never,
					// `$all` of nothing matches nothing, so a block with no field ticked is matched by its size alone.
					blocks: {
						$elemMatch: {
							type: gain.type,
							fields: before.length ? { $size: before.length, $all: [...before] } : { $size: 0 },
						},
					},
				},
				{ $set: { 'blocks.$[block].fields': after } },
				{ arrayFilters: [{ 'block.type': gain.type }] },
			);
			changed ||= result.modifiedCount > 0;
		}
		if (changed) widened += 1;
	}

	// 3. The PR series: six digits while it still holds the first table's four and has issued nothing.
	const stored = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
	const settings = stored ? DocumentNumberingSettings.safeParse(stored.value) : null;
	let digits = 'the PR series already counts in six digits, or follows a format someone chose';
	if (settings && !settings.success) digits = 'the saved numbering settings cannot be read; the PR series is left';
	else if (settings?.success) {
		const accepted = DEFAULT_DOCUMENT_NUMBERING.series.purchaseReturnNote;
		const current = settings.data.series.purchaseReturnNote;
		const prefix = counterId({ series: 'purchaseReturnNote', scope: COMPANY_NUMBER_SCOPE, year: '' });
		const issued =
			settings.data.lockedTypes.includes('purchaseReturnNote') ||
			(await SequenceModel.exists({ _id: { $regex: `^${prefix}` } }).exec());
		if (!issued && JSON.stringify(current) === JSON.stringify({ ...accepted, digits: 4 })) {
			const result = await SiteSettingModel.updateOne(
				{
					_id: 'orders.numbering',
					'value.lockedTypes': { $ne: 'purchaseReturnNote' },
					'value.series.purchaseReturnNote.digits': 4,
				},
				{ $set: { 'value.series.purchaseReturnNote': accepted } },
			).exec();
			if (result.modifiedCount) digits = 'the PR series now counts in six digits';
		}
	}
	const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	return `${count(marked, 'sent return')} marked as issued on the Debit note paper; ${count(widened, 'Purchase return note format')} given the supplier's bill and the tax columns; ${digits}`;
}
