import type { AbroadOrderPolicy } from '@saha-textile/contracts';

/**
 * Export on or off (locations and money brief §5–6, decision 7, approved 7 Dec 2026). Export is on only while
 * Settings › Shipping › Orders abroad is set to standard export; then Record payment's From abroad tab, the Shipped
 * popup's Export block, the invoice's export details and the LUT on a GST registration show. Saha Textile keeps export
 * off (export off, Indian invoice), so none of them shows and nothing changes for today's orders abroad.
 */
export function exportOn(policy: AbroadOrderPolicy): boolean {
	return policy === 'standardExport';
}

/** Goods sent abroad while export is on: their parcel takes a shipping bill and their invoice goes out as an export. */
export function isExport(policy: AbroadOrderPolicy, homeCountry: string, deliveryCountry: string | null | undefined) {
	return exportOn(policy) && !!deliveryCountry && deliveryCountry.trim().toUpperCase() !== homeCountry.toUpperCase();
}

/*
 * Money from abroad (decision 7): what reached the bank from a transfer typed on Record payment › From abroad, worked
 * in whole units so a figure never drifts by a paisa. Kept here, beside the export switch, so the admin's form shows
 * the same rupees the books post.
 */

export interface RemittanceInput {
	/** In the buyer's currency, to the cent. */
	amountSent: number;
	/** Rupees per 1 unit, to 4 places. */
	bankRate: number;
	/** Kept by the banks abroad, in the buyer's currency. */
	foreignCharges: number;
	/** Our bank's charge in rupees, GST included. */
	ourChargesINR: number;
}

export interface RemittanceFigures {
	/** The amount sent at the bank's rate. */
	grossPaise: number;
	/** The foreign banks' charges in rupees: what the gross holds beyond our charge and what was credited. */
	foreignChargesPaise: number;
	ourChargesPaise: number;
	/** What reached the bank. */
	creditedPaise: number;
}

const cents = (amount: number): number => Math.round(amount * 100);
const rateUnits = (rate: number): number => Math.round(rate * 10_000);
/** Cents of a currency at a rate in ten-thousandths of a rupee, to the paisa. */
const atRate = (amountCents: number, rate: number): number => Math.round((amountCents * rateUnits(rate)) / 10_000);

export function remittanceFigures(input: RemittanceInput): RemittanceFigures {
	const sent = cents(input.amountSent);
	const ourChargesPaise = cents(input.ourChargesINR);
	const grossPaise = atRate(sent, input.bankRate);
	const creditedPaise = atRate(sent - cents(input.foreignCharges), input.bankRate) - ourChargesPaise;
	return {
		grossPaise,
		foreignChargesPaise: grossPaise - ourChargesPaise - creditedPaise,
		ourChargesPaise,
		creditedPaise,
	};
}

/** The rupees credited, as the form shows them and the bank statement must match. */
export function rupeesCredited(input: RemittanceInput): number {
	return remittanceFigures(input).creditedPaise / 100;
}
