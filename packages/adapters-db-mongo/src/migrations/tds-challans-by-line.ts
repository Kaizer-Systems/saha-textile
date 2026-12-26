import {
	challanRow,
	onTdsLines,
	sameTdsRow,
	TDS_CHALLAN_LINES,
	tdsRowOf,
	type LinedDeduction,
} from '@saha-textile/core-domain';
import type { TdsChallan, TdsDeduction } from '@saha-textile/contracts';

import { TdsChallanModel } from '../models/cash.model';
import { TDS_CHALLAN_KEY, TDS_CHALLAN_KEY_OF_SECTION } from '../models/guarded-indexes';
import { MongoTdsRepository } from '../repositories/tds.repository';

import { rupees } from './advances-read-wrongly';

/**
 * Migration 0138 (26 Dec 2026). A TDS challan is recorded for its line of the section and its payees (rent of a
 * building apart from a contractor, companies apart from others), and pays only the deductions there.
 *
 * 1. The once-only key counts a challan by its line and payees too, so one bank challan paying two lines is recorded for
 *    each. The new key is built first and the older one (month, section and CIN) dropped after it, so a challan is
 *    never without one. Where a CIN stands twice step 0056 has named it; both wait then.
 * 2. A challan recorded before was for the section as a whole. Where its month has one line it is that line's, and one
 *    whose deductions are all on one line and come to exactly its amount is certain too: neither is named. Every other
 *    one is named for a person, with the deductions it was matched to: it may name another line's deduction on the 26Q,
 *    or have money left that no line can claim. It is undone on Accounts › TDS payable and recorded for its line.
 *
 * No challan, deduction, voucher, amount, month or return is changed. Safe to run twice: a key in place is left alone,
 * and the listing only reads.
 */

type Matched = LinedDeduction & Pick<TdsDeduction, 'partyName' | 'challanId'>;

/** How many challans the answer names. */
const NAMED = 10;

async function keyByLine(): Promise<string> {
	const rows = TdsChallanModel.collection;
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no challan yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const has = (name: string) => live.some((index) => index.name === name);
	if (!has(TDS_CHALLAN_KEY.name)) {
		try {
			await rows.createIndex(TDS_CHALLAN_KEY.key, {
				name: TDS_CHALLAN_KEY.name,
				unique: true,
				partialFilterExpression: TDS_CHALLAN_KEY.partialFilterExpression,
			});
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
			return 'FOR A PERSON: TDS challans by line: a CIN stands twice for one month and section (step 0056 names it), so the key waits; undo the extra one on Accounts › TDS payable and run the step again';
		}
	}
	if (has(TDS_CHALLAN_KEY_OF_SECTION)) await rows.dropIndex(TDS_CHALLAN_KEY_OF_SECTION);
	return 'TDS challans by line: the key is in place';
}

/** Whether what a challan was matched to says which line it was for: all on one line, and exactly its amount. */
function certain(challan: TdsChallan, matched: readonly Matched[]): boolean {
	const paise = matched.reduce((sum, d) => sum + Math.round(d.amountINR * 100), 0);
	const [first] = matched;
	return (
		!!first &&
		paise === Math.round(challan.amountINR * 100) &&
		matched.every((d) => sameTdsRow(tdsRowOf(d), tdsRowOf(first)))
	);
}

const wordsOf = (challan: TdsChallan, matched: readonly Matched[]) => {
	const names = matched.map((d) => `${d.partyName} ${rupees(Math.round(d.amountINR * 100))} (${d.line ?? d.code})`);
	return `${challan.month} ${challan.code}, CIN ${challan.cin}, ${rupees(Math.round(challan.amountINR * 100))}: ${names.length ? `matched to ${names.join(', ')}` : 'matched to nothing'}`;
};

async function listUnplacedChallans(): Promise<string> {
	const store = new MongoTdsRepository();
	const standing = (await store.challans()).filter((challan) => !challan.undone && !challan.line);
	const unsure: string[] = [];
	for (const challan of standing) {
		const month = onTdsLines(
			TDS_CHALLAN_LINES.entries,
			await store.deductions(`${challan.month}-01`, `${challan.month}-31`),
		);
		if (challanRow(challan, month)) continue;
		const matched = month.filter((d) => !d.reversed && d.challanId === challan.id);
		if (!certain(challan, matched)) unsure.push(wordsOf(challan, matched));
	}
	if (!unsure.length) return 'every challan recorded before stands on one line of its section';
	return `FOR A PERSON: ${unsure.length} ${unsure.length === 1 ? 'challan' : 'challans'} recorded for a section as a whole can't be placed on one line of it with certainty, so the 26Q may name the wrong one. Undo each on Accounts › TDS payable and record it again for its line; nothing was changed (${unsure
		.slice(0, NAMED)
		.join('; ')}${unsure.length > NAMED ? `; and ${unsure.length - NAMED} more` : ''})`;
}

export async function tieChallansToTheirLines(): Promise<string> {
	return [await keyByLine(), await listUnplacedChallans()].join('; ');
}
