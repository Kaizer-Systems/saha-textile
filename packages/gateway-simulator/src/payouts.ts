import { indiaTime, rupeesText } from './http.ts';
import type { Charges } from './settings.ts';
import type { StateStore } from './state.ts';

/**
 * Payout files: what a gateway paid into the bank for the payments it took, as the CSV the admin's payout import
 * reads (Accounts › Settlements, its headings guessed from the file). CCAvenue pays each successful payment less its
 * charge and the GST on it; PayPal pays each completed capture in rupees at its rate, less its fee. A courier's COD
 * remittance file is written from the rows a test gives. Each payment is paid out once; `keptBack` and `short` let a
 * test make a payout that holds money back or pays less than it should.
 */

export interface PayoutRequest {
	gateway: 'ccavenue' | 'paypal' | 'cod';
	/** The payout's day, YYYY-MM-DD. */
	date: string;
	payoutReference: string;
	/** Money held back from one payment's row (a reserve), by its reference, in paise. */
	keptBack: { reference: string; paise: number } | null;
	/** A row paid short by this many paise, by its reference. */
	short: { reference: string; paise: number } | null;
	/** COD: the courier's rows (order number and the cash collected, in paise). */
	rows: { orderNumber: string; amountPaise: number; chargesPaise: number }[];
	/** Pay out again payments already in an earlier payout (a gateway paying twice). */
	again: boolean;
}

export interface PayoutRow {
	reference: string;
	orderNumber: string;
	grossPaise: number;
	chargesPaise: number;
	gstPaise: number;
	keptBackPaise: number;
}

export interface Payout {
	gateway: PayoutRequest['gateway'];
	payoutReference: string;
	date: string;
	rows: PayoutRow[];
	/** What reaches the bank. */
	netPaise: number;
	csv: string;
}

const percentOf = (paise: number, percent: number): number => Math.round((paise * percent) / 100);

const csvCell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export function readPayoutRequest(input: Record<string, unknown>): PayoutRequest | string {
	const gateway = input['gateway'];
	if (gateway !== 'ccavenue' && gateway !== 'paypal' && gateway !== 'cod')
		return 'gateway must be ccavenue, paypal or cod';
	const date = String(input['date'] ?? indiaTime(new Date()).slice(0, 10));
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'date must be YYYY-MM-DD';
	const change = (name: string): { reference: string; paise: number } | null | string => {
		const value = input[name] as { reference?: unknown; paise?: unknown } | undefined;
		if (value === undefined) return null;
		return typeof value?.reference === 'string' && Number.isInteger(value.paise) && Number(value.paise) > 0
			? { reference: value.reference, paise: Number(value.paise) }
			: `${name} must be { reference, paise }`;
	};
	const keptBack = change('keptBack');
	const short = change('short');
	if (typeof keptBack === 'string') return keptBack;
	if (typeof short === 'string') return short;
	const rows = Array.isArray(input['rows']) ? (input['rows'] as Record<string, unknown>[]) : [];
	if (gateway === 'cod' && !rows.length) return 'a COD remittance needs rows: [{ orderNumber, amountPaise }]';
	const codRows = rows.map((row) => ({
		orderNumber: String(row['orderNumber'] ?? ''),
		amountPaise: Number(row['amountPaise'] ?? 0),
		chargesPaise: Number(row['chargesPaise'] ?? 0),
	}));
	if (codRows.some((row) => !row.orderNumber || !Number.isInteger(row.amountPaise) || row.amountPaise <= 0))
		return 'each COD row needs an orderNumber and a whole amountPaise above 0';
	return {
		gateway,
		date,
		payoutReference: String(input['payoutReference'] ?? `${gateway.toUpperCase()}-${date.replace(/-/g, '')}`),
		keptBack,
		short,
		rows: codRows,
		again: input['again'] === true,
	};
}

/** The rows the payout pays: every payment not paid out yet (all of them with `again`). */
function gatewayRows(store: StateStore, request: PayoutRequest, charges: Charges, rates: Record<string, number>) {
	const rows: PayoutRow[] = [];
	if (request.gateway === 'ccavenue') {
		for (const order of Object.values(store.state.ccavenue)) {
			const paid = ['Successful', 'Shipped', 'Refunded'].includes(order.apiStatus);
			if (!paid || (order.paidOutIn && !request.again)) continue;
			const chargesPaise = percentOf(order.paidMinor, charges.ccavenuePercent);
			rows.push({
				reference: order.tracking,
				orderNumber: order.orderId,
				grossPaise: order.paidMinor,
				chargesPaise,
				gstPaise: percentOf(chargesPaise, charges.gstPercent),
				keptBackPaise: 0,
			});
			order.paidOutIn = request.payoutReference;
		}
	} else {
		for (const order of Object.values(store.state.paypal)) {
			if (order.captureStatus !== 'COMPLETED' || !order.captureId || (order.paidOutIn && !request.again))
				continue;
			const rate = rates[order.currency] ?? 80;
			const gross = Number(order.value);
			const fee = Math.round(((gross * charges.paypalPercent) / 100 + charges.paypalFixed) * 100) / 100;
			const grossPaise = Math.round(gross * rate * 100);
			rows.push({
				reference: order.captureId,
				orderNumber: order.customId,
				grossPaise,
				chargesPaise: Math.round(fee * rate * 100),
				gstPaise: 0,
				keptBackPaise: 0,
			});
			order.paidOutIn = request.payoutReference;
		}
	}
	return rows;
}

export function makePayout(
	store: StateStore,
	request: PayoutRequest,
	charges: Charges,
	rates: Record<string, number>,
): Payout {
	const rows =
		request.gateway === 'cod'
			? request.rows.map((row) => ({
					reference: row.orderNumber,
					orderNumber: row.orderNumber,
					grossPaise: row.amountPaise,
					chargesPaise: row.chargesPaise,
					gstPaise: percentOf(row.chargesPaise, charges.gstPercent),
					keptBackPaise: 0,
				}))
			: gatewayRows(store, request, charges, rates);
	for (const row of rows) {
		if (request.short?.reference === row.reference) row.grossPaise -= request.short.paise;
		if (request.keptBack?.reference === row.reference) row.keptBackPaise = request.keptBack.paise;
	}
	const netPaise = rows.reduce(
		(sum, row) => sum + row.grossPaise - row.chargesPaise - row.gstPaise - row.keptBackPaise,
		0,
	);
	const cod = request.gateway === 'cod';
	const heading = cod
		? ['Remittance ID', 'Remittance Date', 'Order No', 'COD Amount', 'Charges', 'GST']
		: ['Settlement ID', 'Settlement Date', 'Tracking ID', 'Order No', 'Gross Amount', 'Fee', 'GST', 'Kept Back'];
	const lines = rows.map((row) =>
		(cod
			? [request.payoutReference, request.date, row.orderNumber, row.grossPaise, row.chargesPaise, row.gstPaise]
			: [
					request.payoutReference,
					request.date,
					row.reference,
					row.orderNumber,
					row.grossPaise,
					row.chargesPaise,
					row.gstPaise,
					row.keptBackPaise,
				]
		)
			.map((cell) => (typeof cell === 'number' ? rupeesText(cell) : csvCell(cell)))
			.join(','),
	);
	store.log('simulator', 'payout', `${request.gateway} ${request.payoutReference} ${rows.length} rows`);
	store.save();
	return {
		gateway: request.gateway,
		payoutReference: request.payoutReference,
		date: request.date,
		rows,
		netPaise,
		csv: `${[heading.join(','), ...lines].join('\n')}\n`,
	};
}
