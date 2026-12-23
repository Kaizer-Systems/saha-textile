import { rupees } from '@core/purchasing/purchasing-format';

/**
 * The "Round off" row's amount, as the Order to Invoice brief draws it (pictures 18, 27 and 28): "− ₹0.25" when the
 * whole-rupee rule took paise off, "+₹0.10" when it added them. The figure itself is the server's (the order money
 * rule's, or a quote's); no screen works a round off out.
 */
export function roundOffWords(amountINR: number): string {
	return amountINR < 0 ? `− ${rupees(-amountINR)}` : `+${rupees(amountINR)}`;
}
