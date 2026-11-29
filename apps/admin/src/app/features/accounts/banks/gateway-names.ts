/** Brief 26 revision 8 (E5): the payment gateways money can be paid to, by their own names (the same in every language). */
export const GATEWAY_NAMES: Readonly<Record<string, string>> = {
	ccavenue: 'CCAvenue',
	paypal: 'PayPal',
	razorpay: 'Razorpay',
};

/** The gateways a bank line can name as paid, in the order the pickers list them. */
export const TOP_UP_GATEWAYS = ['ccavenue', 'paypal'] as const;
export type TopUpGateway = (typeof TOP_UP_GATEWAYS)[number];
