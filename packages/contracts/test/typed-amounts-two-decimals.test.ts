import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
	AdvanceGive,
	AssetDisposal,
	BankAccountWrite,
	BillParcelsPick,
	BusinessReceiptWrite,
	BusinessWrite,
	ChargebackRecoveryWrite,
	CounterPaymentWrite,
	CounterSaleWrite,
	ExpenseBillCreditNoteWrite,
	ExpenseBillPayWrite,
	ExpenseBillSetOffWrite,
	ExtraChargeDebitNoteWrite,
	FeeInvoiceLine,
	FixedAssetWrite,
	ForeignRemittanceWrite,
	ManualPaymentWrite,
	OverpaymentRecord,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeOpenWrite,
	PaymentRequestWrite,
	PaypalRefundWrite,
	PrepaidUseWrite,
	PriceAdjustmentWrite,
	ProfitChoice,
	PurchaseOrderLineWrite,
	PurchaseReturnSettle,
	RevisionWay,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	SetOffWrite,
	ShippedWrite,
	SignedEnteredINR,
	SupplierPaymentWrite,
	TdsChallanWrite,
	TdsOnPayment,
} from '../src/index';

interface Def {
	type: string;
	innerType?: Node;
	in?: Node;
	element?: Node;
	shape?: Record<string, Node>;
	options?: Node[];
}
type Node = z.ZodType & { _zod: { def: Def } };

/** One field of a schema, through optional, nullable, default, arrays (`[]`) and union options (their index). */
function field(schema: unknown, path: string): z.ZodType {
	let node = schema as Node;
	const unwrap = () => {
		while (['optional', 'nullable', 'default', 'pipe'].includes(node._zod.def.type))
			node = (node._zod.def.innerType ?? node._zod.def.in) as Node;
	};
	for (const key of path.split('.')) {
		unwrap();
		const def = node._zod.def;
		node = (key === '[]' ? def.element : /^\d+$/.test(key) ? def.options?.[Number(key)] : def.shape?.[key]) as Node;
		if (!node) throw new Error(`no ${key} in ${path}`);
	}
	return node;
}

/**
 * Every amount typed on an accounts document takes two decimals at most, and the server refuses a third the way the
 * admin's boxes now stop one being typed (owner, 23 Dec 2026, B11-ED3T: "only numbers is allowed and upto two decimal
 * places only").
 */
describe('typed amounts on accounts documents (B11-ED3T)', () => {
	const cases: Array<[string, unknown, string]> = [
		['fixed asset cost', FixedAssetWrite, 'costINR'],
		['fixed asset residual value', FixedAssetWrite, 'residualINR'],
		['fixed asset depreciation before the books', FixedAssetWrite, 'depreciationBeforeBooksINR'],
		['asset sold for', AssetDisposal, 'proceedsINR'],
		['bank overdraft limit', BankAccountWrite, 'limitINR'],
		['bank opening balance', BankAccountWrite, 'openingINR'],
		['business credit limit', BusinessWrite, 'customer.creditLimitINR'],
		['business receipt', BusinessReceiptWrite, 'amountINR'],
		['business receipt TDS', BusinessReceiptWrite, 'tdsDeducted.amountINR'],
		['business receipt share for an order', BusinessReceiptWrite, 'allocations.[].amountINR'],
		['set-off', SetOffWrite, 'amountINR'],
		['counter payment', CounterPaymentWrite, 'amountINR'],
		['cash handed at the counter', CounterSaleWrite, 'cashHandedINR'],
		['expense bill paid in its currency', ExpenseBillPayWrite, 'foreignAmount'],
		['expense bill set off', ExpenseBillSetOffWrite, 'amountINR'],
		['prepaid expense used', PrepaidUseWrite, 'amountINR'],
		['supplier credit note line', ExpenseBillCreditNoteWrite, 'lines.[].taxableINR'],
		['money from abroad sent', ForeignRemittanceWrite, 'amountSent'],
		['money from abroad foreign charges', ForeignRemittanceWrite, 'foreignCharges'],
		['money from abroad our charges', ForeignRemittanceWrite, 'ourChargesINR'],
		['payment recorded by hand', ManualPaymentWrite, 'amountINR'],
		['payment link', PaymentRequestWrite, 'amountINR'],
		['extra delivery charge', ShippedWrite, 'extraDeliveryINR'],
		['dispute amount', PaymentDisputeOpenWrite, 'amount'],
		['dispute held', PaymentDisputeOpenWrite, 'heldINR'],
		['dispute fee', PaymentDisputeOpenWrite, 'feeINR'],
		['dispute fee GST', PaymentDisputeOpenWrite, 'feeGstINR'],
		['dispute confirmed held', PaymentDisputeConfirmWrite, 'heldINR'],
		['dispute confirmed fee', PaymentDisputeConfirmWrite, 'feeINR'],
		['dispute confirmed fee GST', PaymentDisputeConfirmWrite, 'feeGstINR'],
		['dispute won back', PaymentDisputeCloseWrite, '0.backINR'],
		['dispute fee back', PaymentDisputeCloseWrite, '0.feeBackINR'],
		['dispute fee GST back', PaymentDisputeCloseWrite, '0.feeGstBackINR'],
		['chargeback recovered', ChargebackRecoveryWrite, 'amountINR'],
		['PayPal refund', PaypalRefundWrite, 'amount'],
		['PayPal refund rupees debited', PaypalRefundWrite, 'rupeesDebitedINR'],
		['PayPal refund fee', PaypalRefundWrite, 'feeINR'],
		['PayPal refund fee GST', PaypalRefundWrite, 'feeGstINR'],
		['pay paid over', OverpaymentRecord, 'amountINR'],
		['pay paid over, each month', OverpaymentRecord, 'perMonthINR'],
		['staff advance', AdvanceGive, 'amountINR'],
		['staff advance, each month', AdvanceGive, 'perMonthINR'],
		['new CTC a year', RevisionWay, '2.yearINR'],
		['purchase order agreed price', PurchaseOrderLineWrite, 'agreedPriceINR'],
		['TDS worked on', TdsOnPayment, 'baseINR'],
		['supplier payment', SupplierPaymentWrite, 'amountINR'],
		['purchase return settled', PurchaseReturnSettle, 'amountINR'],
		['price lowered by', PriceAdjustmentWrite, 'lines.[].lowerByINR'],
		['extra charge debit note', ExtraChargeDebitNoteWrite, 'amountINR'],
		['self invoice taxable value', SelfInvoiceWrite, 'taxableINR'],
		['self invoice paid', SelfInvoicePayWrite, 'amountINR'],
		['fee invoice taxable value', FeeInvoiceLine, 'taxableINR'],
		['fee invoice GST', FeeInvoiceLine, 'gstINR'],
		['TDS challan', TdsChallanWrite, 'amountINR'],
		['TDS challan interest', TdsChallanWrite, 'interestINR'],
		['parcel on a delivery partner’s bill', BillParcelsPick, 'parcels.[].amountINR'],
		['general reserve', ProfitChoice, 'reserveValue'],
	];

	it.each(cases)('%s takes two decimals and refuses a third', (_name, schema, path) => {
		const amount = field(schema, path);
		expect([amount.safeParse(1250.5).success, amount.safeParse(1250.55).success]).toEqual([true, true]);
		expect(amount.safeParse(1250.555).error?.issues.map((issue) => issue.message)).toContain('two_decimals');
	});

	it('takes a bank opening below nought, still with two decimals at most', () => {
		expect(SignedEnteredINR.parse(-15000.25)).toBe(-15000.25);
		expect(SignedEnteredINR.safeParse(-15000.255).error?.issues[0]?.message).toBe('two_decimals');
		expect(BankAccountWrite.shape.openingINR.parse(-2500)).toBe(-2500);
	});

	it('finds a field through its wrappers, and says when one is not there', () => {
		expect(() => field(FixedAssetWrite, 'nothing')).toThrow('no nothing in nothing');
	});
});
