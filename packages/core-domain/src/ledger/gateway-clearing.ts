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

/** What a save changes in a gateway's banks, after the ones both lists begin with: those it takes away, those it adds. */
export function bankChanges(
	saved: readonly GatewayBank[],
	wanted: readonly GatewayBank[],
): { gone: GatewayBank[]; added: GatewayBank[] } {
	const differs = saved.findIndex(
		({ bankAccountId, from }, at) => wanted[at]?.bankAccountId !== bankAccountId || wanted[at]?.from !== from,
	);
	const same = differs < 0 ? saved.length : differs;
	return { gone: saved.slice(same), added: wanted.slice(same) };
}

/** Revision 8 (E1, E2): a gateway can take payments only with its keys set and a bank to pay into. */
export function gatewayReady(keysSet: boolean, banks: readonly GatewayBank[]): boolean {
	return keysSet && banks.length > 0;
}

/**
 * What a gateway payment should bring into a payout (R8-D2), in paise. Always:
 * `netPaise` = the payment's rupees − `chargesPaise` − `gstPaise` + `exchangePaise`.
 */
export interface ExpectedSettlement {
	/** The gateway's fee: its own figure (PayPal) or the agreed charge. Never an exchange result. */
	chargesPaise: number;
	gstPaise: number;
	netPaise: number;
	/**
	 * A gateway that converts the money itself (PayPal): what its rate brought above (+) or below (−) the payment's
	 * rupee value, apart from its fee. 0 for a gateway that takes rupees.
	 */
	exchangePaise: number;
	/** `gateway`: from the gateway's own record of the payment (PayPal); `agreed`: from the charges typed in. */
	source: 'gateway' | 'agreed';
}

const paise = (inr: number) => Math.round(inr * 100);

/**
 * PayPal's own figures for one captured payment, as far as this rule reads them: its fee and the net it converted,
 * both in the currency it took, and the rupees it credits for that net.
 */
type PayPalFigures = NonNullable<OrderPayment['paypal']>;

/**
 * PayPal's fee in rupees, in paise: its own fee figure at the rate PayPal itself credited the payment at (the rupees it
 * credits ÷ the net it converted). Null when its record lacks the fee or the net, or the net is nothing: the fee is
 * then not known as a figure of its own.
 */
function paypalFeePaise(record: PayPalFigures, netPaise: number): number | null {
	const { paypalFee, netAmount } = record;
	if (paypalFee === null || netAmount === null || !(netAmount > 0)) return null;
	return Math.round((netPaise * paypalFee) / netAmount);
}

/**
 * R8-D2: the gateway's own figures when its record gives them (PayPal's receivable in rupees), else the charges agreed
 * for the way of paying (card when it isn't known), with GST on the charge: the rate agreed for it when one is set, else
 * `feeGstRate`, the rate the law gives the fee's service on the payment's day (RS-HSN-RATES, SAC 997158; owner lock:
 * no rate in code), else none. Null for a payment that isn't a gateway's.
 *
 * PayPal takes the payment in the buyer's currency, keeps its fee, and credits the rest in rupees at its own rate. Two
 * things then stand between the payment's rupee value (the order's rupees) and the rupees credited, and each is kept
 * as its own figure, never one mixed number:
 *
 * - the fee: PayPal's own fee figure, in rupees at PayPal's rate. A cost, never below nothing;
 * - the exchange result: what PayPal's rate made of the buyer's money above or below the order's rupees
 *   (credited + fee − the payment's rupees). A gain when above, a loss when below.
 *
 * So the figures always add up, whichever way the rate went, and nothing here can refuse a payment's record: a credit
 * above the order's rupees is a gain, not a charge below zero. When PayPal's record carries no fee figure the two
 * cannot be told apart: a shortfall is then all read as its charges and a credit above the order's rupees as a gain.
 */
export function expectedSettlement(
	payment: Pick<OrderPayment, 'amountINR' | 'gateway' | 'paypal'>,
	agreed: Partial<Record<PaymentGatewayId, GatewayCharges>>,
	way: GatewayWayOfPaying,
	feeGstRate: number | null,
): ExpectedSettlement | null {
	if (!payment.gateway) return null;
	const gross = paise(payment.amountINR);
	const record = payment.paypal;
	const received = record?.receivableINR;
	if (payment.gateway.id === 'paypal' && record && received !== null && received !== undefined) {
		const net = paise(received);
		const charges = paypalFeePaise(record, net) ?? Math.max(0, gross - net);
		return {
			chargesPaise: charges,
			gstPaise: 0,
			netPaise: net,
			exchangePaise: net + charges - gross,
			source: 'gateway',
		};
	}
	const rate = agreed[payment.gateway.id]?.[way];
	if (!rate) return null;
	const charges = Math.round((gross * rate.percent) / 100) + paise(rate.flatINR);
	const gst = Math.round((charges * (rate.gstPercent ?? feeGstRate ?? 0)) / 100);
	return {
		chargesPaise: charges,
		gstPaise: gst,
		netPaise: gross - charges - gst,
		exchangePaise: 0,
		source: 'agreed',
	};
}
