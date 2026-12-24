import type { Settlement } from '@saha-textile/contracts';
import { payoutHolds, payoutPayer } from '@saha-textile/core-domain';

import { SettlementModel } from '../models/bank.model';
import { PaymentMethodModel } from '../models/payment-method.model';

/**
 * Migration 0104 (24 Dec 2026, review R2-11). A payout was known by the name typed for its provider, so the same file
 * imported as "CCAvenue" and then as "CC Avenue" was booked twice. A payout now holds its reference with its bank
 * account and with its gateway or its provider's row (`payoutHolds`), each kept by one payout only. This step gives
 * the payouts already saved theirs: the gateway its name means, the row that gateway or provider has in Settings ›
 * Payment methods, and the references, oldest payout first.
 *
 * A payout whose reference an older one already holds is the same payout booked twice: it keeps none and is named for a
 * person, who checks it against the bank's statement. Only these three fields are written: no payout's money, day,
 * rows or voucher changes. Safe to run twice: a payout that has its references is left as it is, and the ones booked
 * twice are named again.
 */

type Saved = Pick<
	Settlement,
	'kind' | 'provider' | 'payoutReference' | 'bankAccountId' | 'date' | 'netPaise' | 'methodRowId'
> & { _id: string };

/** How many payouts the answer names. */
const NAMED = 10;

const rupees = (paise: number): string =>
	new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

export async function givePayoutsTheirReferences(): Promise<string> {
	const rows = (await PaymentMethodModel.find({}, { parentId: 1, name: 1, gateway: 1 }).lean().exec()).map(
		(row) => ({ ...row, id: String(row._id) }) as unknown as Parameters<typeof payoutPayer>[1][number],
	);
	const waiting = await SettlementModel.find(
		{ holds: { $exists: false }, undone: null },
		{ kind: 1, provider: 1, payoutReference: 1, bankAccountId: 1, date: 1, netPaise: 1, methodRowId: 1 },
	)
		.sort({ createdAt: 1, _id: 1 })
		.lean<Saved[]>()
		.exec();
	let given = 0;
	const twice: string[] = [];
	for (const payout of waiting) {
		const { gateway, methodRowId } = payoutPayer(payout, rows);
		try {
			await SettlementModel.updateOne(
				{ _id: payout._id, holds: { $exists: false } },
				{
					$set: {
						gateway,
						...(methodRowId ? { methodRowId } : {}),
						holds: payoutHolds({ ...payout, gateway, methodRowId }),
					},
				},
			).exec();
			given += 1;
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
			twice.push(
				`${payout.payoutReference} of ${payout.date}, imported as "${payout.provider}", ${rupees(payout.netPaise)}`,
			);
		}
	}
	if (twice.length)
		return `FOR A PERSON: payouts: ${given} given their references; ${twice.length} ${twice.length === 1 ? 'is a payout' : 'are payouts'} an older import already booked. Check each against the bank’s statement on Accounts › Settlements (${twice.slice(0, NAMED).join('; ')}${twice.length > NAMED ? `; and ${twice.length - NAMED} more` : ''}). No money or voucher was changed`;
	return given ? `payouts: ${given} given their references` : 'payouts: every one has its references';
}
