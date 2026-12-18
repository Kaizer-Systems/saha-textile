import type {
	GatewayBank,
	GatewayCharges,
	GatewayWayOfPaying,
	OrderPayment,
	PaymentGatewayId,
} from '@saha-textile/contracts';

/**
 * Brief 26 revision 8 (owner, 30 Nov 2026: "CC Avenue settlement figures and PayPal settlement figures are not mixed up
 * into one holding account"). Each payment gateway's money waits in its own clearing ledger, made when its bank is
 * first chosen; a gateway takes payments only once it has keys and a bank; and each payment carries what it should
 * bring into a payout, so the payout and the bank line can be checked against it.
 */
export const GATEWAY_CLEARING: Readonly<Record<PaymentGatewayId, { role: string; name: string }>> = {
	ccavenue: { role: 'gateway_clearing_ccavenue', name: 'CCAvenue clearing' },
	razorpay: { role: 'gateway_clearing_razorpay', name: 'Razorpay clearing' },
	paypal: { role: 'gateway_clearing_paypal', name: 'PayPal clearing' },
};

/** The bank a gateway pays into on a day: the last one chosen from that day or before (null before the first). */
export function gatewayBankOn(banks: readonly GatewayBank[], day: string): string | null {
	let found: string | null = null;
	for (const bank of banks) if (bank.from <= day) found = bank.bankAccountId;
	return found;
}

/** Revision 8 (E1, E2): a gateway can take payments only with its keys set and a bank to pay into. */
export function gatewayReady(keysSet: boolean, banks: readonly GatewayBank[]): boolean {
	return keysSet && banks.length > 0;
}

/** What a gateway payment should bring into a payout (R8-D2), in paise. */
export interface ExpectedSettlement {
	chargesPaise: number;
	gstPaise: number;
	netPaise: number;
	/** `gateway`: from the gateway's own record of the payment (PayPal); `agreed`: from the charges typed in. */
	source: 'gateway' | 'agreed';
}

const paise = (inr: number) => Math.round(inr * 100);

/**
 * R8-D2: the gateway's own figures when its record gives them (PayPal's receivable in rupees), else the charges agreed
 * for the way of paying (card when it isn't known), with GST on the charge: the rate agreed for it when one is set, else
 * `feeGstRate`, the rate the law gives the fee's service on the payment's day (RS-HSN-RATES, SAC 997158; owner lock:
 * no rate in code), else none. Null for a payment that isn't a gateway's.
 *
 * PayPal's charges are what it keeps of the payment's rupees: paid less what it credits. When its conversion credits
 * more rupees than the order's value (the 6% markup of DEC-PAYPAL-FX, or a better rate on the day), it kept nothing:
 * the charges are ₹0 and the extra is an exchange gain, never a charge below zero (a record that can't be saved).
 */
export function expectedSettlement(
	payment: Pick<OrderPayment, 'amountINR' | 'gateway' | 'paypal'>,
	agreed: Partial<Record<PaymentGatewayId, GatewayCharges>>,
	way: GatewayWayOfPaying,
	feeGstRate: number | null,
): ExpectedSettlement | null {
	if (!payment.gateway) return null;
	const gross = paise(payment.amountINR);
	const received = payment.paypal?.receivableINR;
	if (payment.gateway.id === 'paypal' && received !== null && received !== undefined) {
		const net = paise(received);
		return { chargesPaise: Math.max(0, gross - net), gstPaise: 0, netPaise: net, source: 'gateway' };
	}
	const rate = agreed[payment.gateway.id]?.[way];
	if (!rate) return null;
	const charges = Math.round((gross * rate.percent) / 100) + paise(rate.flatINR);
	const gst = Math.round((charges * (rate.gstPercent ?? feeGstRate ?? 0)) / 100);
	return { chargesPaise: charges, gstPaise: gst, netPaise: gross - charges - gst, source: 'agreed' };
}
