import type { BankAccount } from '@saha-textile/contracts';

/**
 * Brief 26 B6–B8: which bank accounts a location may use, and what keeps an account from being switched off. A bank
 * account is linked to any number of locations, or to none; a location's cash sheet deposits only into one linked to
 * it, so a location with none of its own can't deposit or move cash until one is linked (B7).
 */

type Linked = Pick<BankAccount, 'id' | 'ledgerId' | 'active' | 'locationIds'>;

/** The active accounts used at a location. */
export function banksAt<T extends Linked>(accounts: readonly T[], locationId: string): T[] {
	return accounts.filter((a) => a.active && a.locationIds.includes(locationId));
}

/** The location an account's own vouchers are booked at: the one asked for when it is linked, else its first. */
export function booksLocation(write: Pick<BankAccount, 'locationId' | 'locationIds'>): string | null {
	const [first = write.locationId] = write.locationIds;
	return write.locationId && write.locationIds.includes(write.locationId) ? write.locationId : first;
}

/** Why an account can't be switched off (B8): linked to locations, money still landing in it, claims paying from it. */
export type BankInUse = 'linked_to_locations' | 'money_lands_here' | 'claims_pay_from_it';

export function bankInUse(facts: { locations: number; lands: number; claims: number }): BankInUse[] {
	const reasons: BankInUse[] = [];
	if (facts.locations) reasons.push('linked_to_locations');
	if (facts.lands) reasons.push('money_lands_here');
	if (facts.claims) reasons.push('claims_pay_from_it');
	return reasons;
}

/** B6: a transfer between two bank accounts, posted as one contra: the receiving account debited, the other credited. */
export function bankTransferPosting(
	amountPaise: number,
	fromLedgerId: string,
	toLedgerId: string,
): { ledger: { id: string }; debitPaise?: number; creditPaise?: number }[] {
	return [
		{ ledger: { id: toLedgerId }, debitPaise: amountPaise },
		{ ledger: { id: fromLedgerId }, creditPaise: amountPaise },
	];
}
