import { DocumentFormatModel } from '../models/index';
import { seedDocumentFormatsStep } from './document-formats';

/**
 * Migration 0024 (locations brief §9, 9.1, approved 7 Dec 2026): the statements move into the Document formats
 * builder. Every format saved before makes a PDF (it says so now), and the profit and loss account, the balance sheet
 * and P&L by location get our starter formats, one PDF and one Excel each, switched on; they reproduce the approved
 * sample files, so nothing prints from code any more. A format already stored is never overwritten.
 */
export async function moveStatementsIntoFormats(): Promise<string> {
	const marked = await DocumentFormatModel.updateMany(
		{ $or: [{ output: { $exists: false } }, { output: null }] },
		{ $set: { output: 'pdf' } },
	).exec();
	const seeded = await seedDocumentFormatsStep();
	return `marked ${marked.modifiedCount} format${marked.modifiedCount === 1 ? '' : 's'} as PDF; ${seeded}`;
}
