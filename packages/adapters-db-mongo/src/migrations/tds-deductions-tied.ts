import { challanTies, onTdsLines, TDS_CHALLAN_LINES } from '@saha-textile/core-domain';

import { TdsChallanModel } from '../models/cash.model';
import { MongoTdsRepository } from '../repositories/tds.repository';

/**
 * Migration 0090 (24 Dec 2026, audit C-12). The 26Q names the challan that paid each TDS deduction. The two were matched
 * only at the moment a challan was recorded, so a deduction entered after its challan, or left waiting when another was
 * reversed, stayed with none though its tax was paid. The match is now worked out again with every change of the month
 * and section; this step works it out once for what is already there: for each month and section with a standing
 * challan, the deductions still without one take theirs by the same rule (core `challanTies`: oldest first, as far as the
 * money paid reaches; one already matched keeps its challan).
 *
 * Only that link is written. No deduction, challan, amount, voucher, month or return changes. Safe to run twice: a
 * deduction that has its challan is left alone.
 */
export async function tieTdsDeductions(): Promise<string> {
	const store = new MongoTdsRepository();
	const paid = await TdsChallanModel.aggregate<{ _id: { month: string; code: string } }>([
		{ $match: { undone: null } },
		{ $group: { _id: { month: '$month', code: '$code' } } },
		{ $sort: { '_id.month': 1, '_id.code': 1 } },
	]);
	const challans = await store.challans();
	let tied = 0;
	let waiting = 0;
	for (const {
		_id: { month, code },
	} of paid) {
		// Each on its line of the section, by the rule data as shipped: a challan pays the deductions of its own row.
		const deductions = onTdsLines(TDS_CHALLAN_LINES.entries, await store.deductions(`${month}-01`, `${month}-31`));
		const ties = challanTies(deductions, challans, month, code);
		// One at a time: a deduction someone's payment or challan matched meanwhile keeps what it was given.
		for (const tie of ties) await store.tieChallan([tie.deductionId], tie.challanId);
		tied += ties.length;
		waiting += deductions.filter((d) => d.code === code && !d.reversed && !d.challanId).length - ties.length;
	}
	return tied || waiting
		? `TDS deductions: ${tied} took the challan that paid ${tied === 1 ? 'it' : 'them'}; ${waiting} not covered by a challan yet`
		: 'TDS deductions: every one a challan paid names it';
}
