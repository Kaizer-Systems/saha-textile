import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { BusinessSetOffShare, LedgerSide, PartyOpening, PaymentVoucher } from '@saha-textile/contracts';
import {
	openingLeft,
	type PartyOpeningRepository,
	roundMoney,
	type TransactionContext,
	voucherSettledINR,
	withoutSetOff,
	withSetOff,
} from '@saha-textile/core-domain';

import { PARTY_OPENING_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const changed = () => new ConflictException(accountsRefusal('opening_changed'));

/**
 * The bills still unpaid when the books started, as whatever settles them sees them: a payment voucher, a receipt on
 * account, a set-off, money paid ahead. Every change reads the bill again in the caller's transaction and is saved
 * over the version read there, so two at once never settle it twice, and never by more than is left on it.
 */
@Injectable()
export class OpeningBills {
	constructor(
		@Inject(PARTY_OPENING_REPOSITORY)
		private readonly store: Pick<PartyOpeningRepository, 'get' | 'forBusiness' | 'save'>,
	) {}

	/** A side's opening bills with something left on them, the oldest first. */
	async unpaid(businessId: string, side: LedgerSide): Promise<PartyOpening[]> {
		return (await this.store.forBusiness(businessId)).filter(
			(opening) =>
				opening.side === side &&
				opening.kind === 'bill' &&
				opening.status === 'standing' &&
				openingLeft(opening) > 0,
		);
	}

	/** The part of each of a business's opening bills that one receipt, set-off or advance settled and that stands. */
	async settledBy(
		businessId: string,
		setOffId: string,
	): Promise<{ id: string; number: string; share: BusinessSetOffShare }[]> {
		return (await this.store.forBusiness(businessId)).flatMap((opening) =>
			(opening.businessSetOffs ?? [])
				.filter((share) => share.setOffId === setOffId && !share.undone)
				.map((share) => ({ id: opening.id, number: opening.number, share })),
		);
	}

	settle(id: string, share: BusinessSetOffShare, at: string, context: TransactionContext): Promise<PartyOpening> {
		return this.change(id, at, context, (opening) => withSetOff(opening, share));
	}

	/** Takes a share off again, its row marked undone. */
	unsettle(
		id: string,
		setOffId: string,
		undone: NonNullable<BusinessSetOffShare['undone']>,
		at: string,
		context: TransactionContext,
	): Promise<PartyOpening> {
		return this.change(id, at, context, (opening) => withoutSetOff(opening, setOffId, undone));
	}

	/** A payment voucher on a supplier's opening bill. */
	pay(voucher: PaymentVoucher, at: string, context: TransactionContext): Promise<PartyOpening> {
		return this.change(voucher.against.id, at, context, (opening) => ({
			...opening,
			paidINR: roundMoney(opening.paidINR + voucherSettledINR(voucher)),
			paymentVouchers: [...opening.paymentVouchers, { id: voucher.id, number: voucher.number }],
		}));
	}

	/** Its voucher cancelled: the bill is owed what it paid again. */
	unpay(voucher: PaymentVoucher, at: string, context: TransactionContext): Promise<PartyOpening> {
		return this.change(voucher.against.id, at, context, (opening) => ({
			...opening,
			paidINR: roundMoney(opening.paidINR - voucherSettledINR(voucher)),
			paymentVouchers: opening.paymentVouchers.filter((paid) => paid.id !== voucher.id),
		}));
	}

	private async change(
		id: string,
		at: string,
		context: TransactionContext,
		to: (opening: PartyOpening) => PartyOpening | null,
	): Promise<PartyOpening> {
		const opening = await this.store.get(id, context);
		const next = opening?.status === 'standing' && opening.kind === 'bill' ? to(opening) : null;
		if (!opening || !next || openingLeft(next) < 0) throw changed();
		return this.store.save({ ...next, updatedAt: at }, opening.version, context).catch((error: Error) => {
			throw error.message === 'opening_changed' ? changed() : error;
		});
	}
}
