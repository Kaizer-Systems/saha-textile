import type { PaymentLogo, PaymentLogos } from '@saha-textile/contracts';

/** A logo's name, its size on screen, and its files by pixel density: the first at 1x, the next at 2x, then 3x. */
type LogoFiles = readonly [name: string, width: number, height: number, files: readonly string[]];

/**
 * The payment brands' own logos (owner, 26 Dec 2026), unaltered on white and all one height, because the brands ask
 * for equal size. They stand in Spaces under this folder; a file's name ends in its content's hash, so a new picture is
 * a new name and the CDN may keep each one for a year.
 *
 * BHIM UPI is the mark NPCI gives merchants for online acceptance; the PayPal one is PayPal's mark for a list of ways
 * to pay. American Express and CCAvenue wait for a written answer: if either is refused, its line goes.
 */
const FOLDER = 'brand/payment-logos';

const RUPEES: readonly LogoFiles[] = [
	['Visa', 60, 36, ['visa-60w-8d8cca99', 'visa-120w-d3c41821', 'visa-180w-538040a7']],
	['Mastercard', 60, 36, ['mastercard-60w-fdb0c23f', 'mastercard-120w-c59d1c8f', 'mastercard-180w-d903188b']],
	['RuPay', 60, 36, ['rupay-60w-205ae330', 'rupay-120w-ce403244', 'rupay-180w-3e8676a4']],
	[
		'American Express',
		60,
		36,
		['american-express-60w-4902e5aa', 'american-express-120w-a03eec22', 'american-express-180w-5f90ffdd'],
	],
	['BHIM UPI', 112, 36, ['bhim-upi-112w-d4158b63', 'bhim-upi-224w-bfa0b13e', 'bhim-upi-336w-76b09702']],
	['CCAvenue', 92, 36, ['ccavenue-92w-ce9823a4', 'ccavenue-184w-f80f2d5c']],
];

const OTHER_CURRENCIES: readonly LogoFiles[] = [
	['PayPal', 58, 36, ['paypal-58w-5bad11d1', 'paypal-116w-95e6075c', 'paypal-174w-90d2338d']],
];

/** The logos with their CDN addresses: the rupee gateway's brands, and PayPal for every other currency. */
export function paymentLogos(getUrl: (key: string) => string): PaymentLogos {
	const resolved = ([name, width, height, files]: LogoFiles): PaymentLogo => {
		const urls = files.map((file) => getUrl(`${FOLDER}/${file}.webp`));
		return {
			name,
			url: urls[0] as string,
			srcset: urls.map((url, index) => `${url} ${index + 1}x`).join(', '),
			width,
			height,
		};
	};
	return { rupees: RUPEES.map(resolved), otherCurrencies: OTHER_CURRENCIES.map(resolved) };
}
