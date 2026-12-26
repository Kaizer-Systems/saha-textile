import { Inject, Injectable } from '@nestjs/common';
import type { BOOKS_DATE_FIELDS, CashSheet, JournalVoucher, PermissionCode } from '@saha-textile/contracts';
import type { CashRepository, DateRecordFacts, GeneralLedgerRepository } from '@saha-textile/core-domain';

import { CASH_REPOSITORY, GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';
import type { PlaceKind } from '../locations/place.decorator';
import type { DateReader } from './date-records';

/** A reversal is dated on or after its voucher: up to today, or on the voucher's own day when that lies ahead. */
export const reversalFacts = (voucher: Pick<JournalVoucher, 'date'>): DateRecordFacts => ({
	follows: [{ event: 'voucher', on: voucher.date }],
	ownDay: voucher.date,
});

/** A loan is due, and a deposit matures, on or after the day it was opened. */
export const maturesFacts = (openedOn: string | null): DateRecordFacts => ({
	follows: [{ event: 'account_opened', on: openedOn }],
});

/** Cash goes to the bank on or after the day it was counted. */
export const depositFacts = (sheet: Pick<CashSheet, 'date'>): DateRecordFacts => ({
	follows: [{ event: 'cash_sheet', on: sheet.date }],
});

/** A gateway or a machine pays out on or after the day the money was taken, for each payment or sale it pays. */
export const payoutFacts = (takenOn: readonly string[]): DateRecordFacts => ({
	follows: takenOn.map((on) => ({ event: 'taken', on })),
});

/** A month's tax (its TDS, its GST) is paid from the first day of that month on. */
export const taxPaidFacts = (month: string): DateRecordFacts => ({
	follows: [{ event: 'tax_month', on: `${month}-01` }],
});

/** The days of the books: vouchers, suppliers' bills, and money paid, moved or owed. */
@Injectable()
export class BooksDateRecords {
	readonly readers: Readonly<Record<(typeof BOOKS_DATE_FIELDS)[number], DateReader>>;

	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY) books: Pick<GeneralLedgerRepository, 'getVoucher'>,
		@Inject(CASH_REPOSITORY) cash: Pick<CashRepository, 'sheet'>,
	) {
		/** A field its record says nothing about: what limits it beside the rules stands in the same form. */
		const plain = (enter: PermissionCode, place: PlaceKind | null = null, ask = [enter]): DateReader => ({
			ask,
			enter,
			place,
			read: async () => ({}),
		});
		const bill = plain('expense_bill.create', 'expenseBill', ['expense_bill.create', 'accounts.post']);
		const bank = plain('accounts.edit', 'bankAccount');
		const payout = plain('accounts.edit');
		this.readers = {
			'voucher.date': plain('accounts.post', 'voucher'),
			'voucherReversal.date': {
				...plain('accounts.post', 'voucher'),
				read: async ({ record }) => {
					const voucher = record ? await books.getVoucher(record) : null;
					return voucher && reversalFacts(voucher);
				},
			},
			'purchase.billDate': plain('purchase.create', 'purchaseEntry', ['purchase.create', 'purchase.post']),
			'purchasePayment.paidOn': plain('purchase.payment', 'purchaseEntry'),
			'selfInvoicePayment.paidOn': plain('purchase.payment', 'selfInvoice'),
			'expenseBill.billDate': bill,
			'expenseBill.assetPutToUseOn': bill,
			'expenseBillPayment.paidOn': plain('purchase.payment', 'expenseBill'),
			'feeInvoice.date': plain('accounts.edit'),
			'supplierAdvance.paidOn': plain('accounts.edit'),
			'partyOpeningPayment.paidOn': plain('accounts.edit'),
			'bankTransfer.date': bank,
			'bankStatement.lineDate': bank,
			'bankAccount.openingOn': bank,
			'bankAccount.maturesOn': bank,
			'settlement.date': payout,
			'settlement.salesDate': payout,
			'cashSheet.depositDate': {
				...plain('cash.manage', 'cashSheet'),
				read: async ({ record }) => {
					const sheet = record ? await cash.sheet(record) : null;
					return sheet && depositFacts(sheet);
				},
			},
			'petty.billDate': plain('cash.count', 'cashBox'),
			'expenseClaim.spentOn': {
				...plain('expense_claim.create'),
				// `about`: somebody else, whom a manager claims for; the claimant's own limit isn't the manager's.
				read: async ({ about }) => ({ forAnother: !!about }),
			},
			'tdsChallan.paidOn': plain('accounts.edit'),
			'gstSetOff.paidOn': plain('accounts.post'),
			'asset.putToUseOn': plain('accounts.post'),
			'depreciation.month': plain('accounts.post'),
		};
	}
}
