import {
	DEFAULT_DOCUMENT_NUMBERING,
	DocumentNumberingSettings,
	type NumberedDocumentType,
} from '@saha-textile/contracts';

import { SiteSettingModel } from '../models/index';
import { InventorySettingsModel, SequenceModel } from '../models/purchasing.model';
import { seriesFromPurchaseFormat } from './orders-businesses-zones';

/**
 * Migration 0038 (numbering review, 23 Dec 2026, chunk N2). Purchase entries, purchase orders, opening stock and stock
 * counts used to print from the purchase settings' own formats (`PE/{fy}/{seq6}`), whatever Settings › Document
 * numbering's series said. They are now numbered from those series by the one allocator, on the same counters, so the
 * counts carry on. This step makes the series say what was printed:
 *
 * - a series that has already issued a number here takes the format it issued with and is locked, so one type never
 *   runs two formats (migration 0010 did this only for a database with no numbering record yet);
 * - a series that has issued nothing and still holds the first table's digits (PO 4, PE 5, SC 3) takes six, like
 *   every other series; a format someone chose is kept.
 *
 * Safe to run twice: a locked series is left alone, and a series already on six digits has nothing to change.
 */

/** The four papers, with their counter's name and the digits the first table gave them. */
const PURCHASE_PAPERS: ReadonlyArray<{ type: NumberedDocumentType; counter: string; firstDigits: number }> = [
	{ type: 'purchaseEntry', counter: 'PE', firstDigits: 5 },
	{ type: 'purchaseOrder', counter: 'PO', firstDigits: 4 },
	{ type: 'openingStock', counter: 'OS', firstDigits: 6 },
	{ type: 'stockCount', counter: 'SC', firstDigits: 3 },
];

export async function keepPurchaseNumberSeries(): Promise<string> {
	// Migration 0010 wrote the numbering record; a database without one starts from the accepted table.
	await SiteSettingModel.updateOne(
		{ _id: 'orders.numbering' },
		{ $setOnInsert: { value: DEFAULT_DOCUMENT_NUMBERING } },
		{ upsert: true },
	).exec();
	const stored = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
	const settings = DocumentNumberingSettings.safeParse(stored?.value);
	// A saved record that no longer reads is left for a person; numbers are refused until it does.
	if (!settings.success) return 'the saved numbering settings cannot be read; nothing changed';
	const inventory = await InventorySettingsModel.findById('inventory')
		.lean<{ numberFormats?: Record<string, string> }>()
		.exec();
	const locked: string[] = [];
	const widened: string[] = [];
	const unreadable: string[] = [];
	const before = PURCHASE_PAPERS.filter((paper) => settings.data.lockedTypes.includes(paper.type));
	for (const paper of PURCHASE_PAPERS) {
		if (before.includes(paper)) continue;
		const accepted = DEFAULT_DOCUMENT_NUMBERING.series[paper.type];
		const current = settings.data.series[paper.type];
		if (await SequenceModel.exists({ _id: { $regex: `^${paper.counter}:` } }).exec()) {
			const used = seriesFromPurchaseFormat(
				inventory?.numberFormats?.[paper.type] ?? `${paper.counter}/{fy}/{seq6}`,
			);
			if (!used) unreadable.push(paper.type);
			await SiteSettingModel.updateOne(
				{ _id: 'orders.numbering' },
				{
					$set: { [`value.series.${paper.type}`]: used ?? current },
					$addToSet: { 'value.lockedTypes': paper.type },
				},
			).exec();
			locked.push(paper.type);
		} else if (JSON.stringify(current) === JSON.stringify({ ...accepted, digits: paper.firstDigits })) {
			// Opening stock's first digits were six already, so its write changes nothing.
			await SiteSettingModel.updateOne(
				{ _id: 'orders.numbering', 'value.lockedTypes': { $ne: paper.type } },
				{ $set: { [`value.series.${paper.type}`]: accepted } },
			).exec();
			if (paper.firstDigits !== accepted.digits) widened.push(paper.type);
		}
	}
	return [
		...(before.length ? [`${before.map((paper) => paper.type).join(', ')} locked already, left alone`] : []),
		locked.length
			? `kept the issued format of ${locked.join(', ')} and locked it`
			: 'no other purchase series had issued',
		widened.length ? `${widened.join(', ')} now count in six digits` : 'no unused series needed six digits',
		...(unreadable.length
			? [`the old format of ${unreadable.join(', ')} could not be read; its series is kept`]
			: []),
	].join('; ');
}
