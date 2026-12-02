import type { DocumentBlock, DocumentKind } from '@saha-textile/contracts';
import { upgradeFormatBlocks } from '@saha-textile/core-domain';

import { DocumentFormatModel } from '../models/index';

/**
 * Migration 0020 (payroll documents brief, revisions 4–6, approved 2 Dec 2026): every saved format gains what ours
 * now has, keeping what it chose: the heading's phone and email, the payslip's income tax rows, the computer-made
 * line's tick, the letter's own words and the return note's signature block. A format that has them is left alone.
 */
export async function upgradeDocumentFormatsForSignatures(): Promise<string> {
	const formats = await DocumentFormatModel.find({}, { doc: 1, blocks: 1 }).lean().exec();
	let changed = 0;
	for (const format of formats) {
		const blocks = upgradeFormatBlocks(format.doc as DocumentKind, format.blocks as DocumentBlock[]);
		if (!blocks) continue;
		await DocumentFormatModel.updateOne({ _id: format._id }, { $set: { blocks } }).exec();
		changed += 1;
	}
	return `document formats brought up to date: ${changed}`;
}
