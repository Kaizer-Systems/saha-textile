import { DocumentFormatModel } from '../models/index';

/** Our three tax invoice formats: Saha Textile standard, Compact and Counter receipt. */
const STARTER_TAX_INVOICES = ['dfm_taxInvoice_standard', 'dfm_taxInvoice_compact', 'dfm_taxInvoice_counter'];

/**
 * Migration 0036 (Salesman and commission brief, R3-3, decided 23 Dec 2026): our three tax invoice formats gain the
 * Salesman line in their Document details block, ticked, right after Order date (or at the end when Order date is
 * off). It prints who sold a counter bill and is left out on bills not made at a counter. A format that already has it
 * is left alone; formats a business made itself are offered the line, unticked.
 */
export async function addSalesmanToStarterTaxInvoices(ids: readonly string[] = STARTER_TAX_INVOICES): Promise<string> {
	const formats = await DocumentFormatModel.find({ _id: { $in: [...ids] } })
		.lean<Array<{ _id: string; blocks: Array<{ type: string; fields: string[] }> }>>()
		.exec();
	let changed = 0;
	for (const format of formats) {
		const facts = format.blocks.find((block) => block.type === 'facts');
		if (!facts || facts.fields.includes('salesman')) continue;
		const at = facts.fields.indexOf('orderDate');
		const fields = [...facts.fields];
		fields.splice(at === -1 ? fields.length : at + 1, 0, 'salesman');
		const result = await DocumentFormatModel.updateOne(
			{ _id: format._id, 'blocks.type': 'facts', 'blocks.fields': { $ne: 'salesman' } },
			{ $set: { 'blocks.$.fields': fields } },
		).exec();
		changed += result.modifiedCount;
	}
	return `added the Salesman line to ${changed} tax invoice format${changed === 1 ? '' : 's'}`;
}
