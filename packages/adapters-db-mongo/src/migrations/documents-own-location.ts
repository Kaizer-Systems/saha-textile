import type { DocumentBlock, DocumentKind } from '@saha-textile/contracts';
import { DOCUMENT_SPECS, upgradeSellerLines } from '@saha-textile/core-domain';

import { DocumentFormatModel, LocationModel, LocationVersionModel } from '../models/index';
import type { AggregateDoc } from '../models/purchasing.model';
import { documentLineRules } from './document-line-rules';

/**
 * Migration 0025 (locations brief §9b, 9.2, approved 7 Dec 2026): every document prints its own location's details.
 * Saved formats' seller blocks get the seller lines in place of their one party tick, and their footers the
 * jurisdiction tick (it prints only for a location that has one); each location's details as they are now become its
 * first version, from the start, so every document issued before prints them as it did. Safe to run again. The lines
 * ours ticks follow the document-line rules of the day it runs (owner lock, 12 Dec 2026).
 */
export async function printDocumentsAtTheirLocation(): Promise<string> {
	let formats = 0;
	const all = await DocumentFormatModel.find({}).lean().exec();
	const rules = await documentLineRules();
	for (const format of all) {
		const doc = format.doc as DocumentKind;
		if (!DOCUMENT_SPECS[doc]) continue;
		const blocks = format.blocks as DocumentBlock[];
		let next = upgradeSellerLines(doc, blocks, rules) ?? blocks;
		const footer = DOCUMENT_SPECS[doc].blocks.find((item) => item.type === 'footer');
		// Runs once (the migrations ledger), so a jurisdiction the shop untick later is never put back.
		if (
			footer?.fields.includes('jurisdiction') &&
			next.some((item) => item.type === 'footer' && !item.fields.includes('jurisdiction'))
		)
			next = next.map((item) =>
				item.type === 'footer' && !item.fields.includes('jurisdiction')
					? { ...item, fields: ['jurisdiction', ...item.fields] }
					: item,
			);
		if (next === blocks) continue;
		await DocumentFormatModel.updateOne(
			{ _id: format._id },
			{ $set: { blocks: next }, $inc: { version: 1 } },
		).exec();
		formats += 1;
	}
	let versions = 0;
	const locations = await LocationModel.find({}).lean<AggregateDoc[]>().exec();
	for (const location of locations) {
		if (await LocationVersionModel.exists({ locationId: location._id })) continue;
		const { _id, ...rest } = location;
		await LocationVersionModel.updateOne(
			{ _id: `${_id}@start` },
			{ $setOnInsert: { ...rest, locationId: _id, from: '1970-01-01T00:00:00.000Z' } },
			{ upsert: true },
		).exec();
		versions += 1;
	}
	return `updated ${formats} format${formats === 1 ? '' : 's'}; kept the first version of ${versions} location${versions === 1 ? '' : 's'}`;
}
