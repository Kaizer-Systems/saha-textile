import {
	type Business,
	type LedgerEntry,
	type Order,
	type OrderAddress,
	type OrderPayment,
	type StockCount,
	gstStateName,
} from '@saha-textile/contracts';
import {
	type OpeningStockRecord,
	type VoucherType,
	OUTSIDE_INDIA_STATE,
	VOUCHER_TITLES,
	formatQuantity,
	gstPlaceName,
	istDay,
	moneyMovedDay,
	orderAt,
	paperDay,
	placeOfSupplyCode,
	rupeesInWords,
} from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData, DocumentRow } from './document-data';

/**
 * Receipt vouchers, journal vouchers, stock count sheets and opening stock, printed from the records the shop already
 * keeps (owner, 23 Nov: "build them all"), on their document formats. Each builder fills only fields its document's
 * spec names (core `DOCUMENT_SPECS`), with values formatted as the formats print them.
 */

/** "₹10,000.00": documents always print paise. */
export const money = (rupees: number): string =>
	`₹${rupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ADVANCE_TAX = 'None: an advance for goods carries no GST';

/** How a payment came in, in the documents' language. */
const PAYMENT_METHOD_WORDS: Readonly<Record<string, string>> = {
	gateway: 'Online',
	upi: 'UPI',
	bankTransfer: 'Bank transfer',
	cashOnDelivery: 'Cash on delivery',
	onAccount: 'On account',
	setOff: 'Set-off',
	cash: 'Cash',
	card: 'Card',
	wallet: 'Wallet',
	giftCard: 'Gift card balance',
	heldMoney: 'Money held on an earlier order',
};

/** A method's words; one these don't know is printed as it was written. */
export const paymentMethodWords = (method: string): string => PAYMENT_METHOD_WORDS[method] ?? method;

/** What a receipt voucher prints of money received: a payment, or a payment back after a lost dispute (W17). */
export type ReceiptPayment = Pick<
	OrderPayment,
	'receiptNumber' | 'receivedOn' | 'recordedAt' | 'amountINR' | 'method' | 'reference' | 'gateway'
>;

/** Goods are supplied where delivery ends: the delivery State with its GST code, or outside the company's country. */
export function placeOfSupply(address: OrderAddress | null | undefined, homeCountry: string): string {
	if (!address) return '';
	const code = placeOfSupplyCode(address, homeCountry);
	if (!code) return address.state ?? '';
	if (code === OUTSIDE_INDIA_STATE) return gstPlaceName(code);
	return `${gstStateName(code) ?? address.state ?? ''} (${code})`;
}

function addressLines(address: OrderAddress | null | undefined): string[] {
	if (!address) return [];
	return [
		address.fullName,
		address.line1,
		address.line2 ?? '',
		[address.city, address.state, address.postalCode].filter(Boolean).join(', '),
	].filter(Boolean);
}

/** The day in India: a moment after 18:30 UTC is already the next day there. */
const dayOf = (iso: string): string => istDay(iso);

/** The paper a receipt's number was issued on and the India day it was issued, from the register of issued numbers. */
export interface IssuedReceipt {
	paper: Extract<VoucherType, 'receipt' | 'moneyReceipt'>;
	issuedOn: string;
}

/**
 * What a receipt prints as its title and its date (numbering review, 23 Dec 2026, N4 and N7). The title is the
 * paper's: a GST receipt voucher, or a money receipt, which never prints as a voucher. The date is the paper's one
 * date by core `PAPER_KINDS` (the day it is issued), with the day the money was received beside it when that is
 * another day. A number from before the register reads as a receipt voucher issued when its record was made.
 */
function receiptHead(issued: IssuedReceipt | null, receivedOn: string, recordedOn: string) {
	const paper = issued?.paper ?? 'receipt';
	const issuedOn = issued?.issuedOn ?? recordedOn;
	const day = paperDay(paper, receivedOn, issuedOn);
	const moved = moneyMovedDay(paper, receivedOn, issuedOn);
	return {
		paper,
		title: VOUCHER_TITLES[paper],
		date: longDate(day),
		dateLine: moved ? `${longDate(day)} (received on ${longDate(moved)})` : longDate(day),
		// Only an advance is a receipt voucher, and only it says what tax an advance carries.
		taxOnAdvance: paper === 'receipt' ? ADVANCE_TAX : '',
	};
}

/**
 * The paper for money received against an order: a receipt voucher (RC series, rule 50) for an advance, a money
 * receipt (MR) for money against an invoice already made.
 */
export function orderReceiptData(
	order: Order,
	payment: ReceiptPayment,
	seller: DocumentData['seller'],
	/** The company's own country (`DocumentFormatsService.homeCountry`): a delivery outside it is a supply abroad. */
	homeCountry: string,
	issued: IssuedReceipt | null = null,
): DocumentData {
	const number = payment.receiptNumber ?? '';
	const recordedOn = dayOf(payment.recordedAt);
	// The buyer as the order had it then: a business's later name and GSTIN are on what is issued after them.
	const { addresses, buyer } = orderAt(order, payment.recordedAt);
	const head = receiptHead(issued, payment.receivedOn ?? recordedOn, recordedOn);
	const billing = addresses?.billing ?? addresses?.delivery ?? null;
	const payer = buyer?.gstin
		? [...addressLines(billing), `GSTIN ${buyer.gstin}`]
		: addressLines(billing).length
			? addressLines(billing)
			: [buyer?.name ?? ''].filter(Boolean);
	return {
		doc: 'receipt',
		title: head.title,
		number,
		date: head.date,
		seller,
		values: {
			receiptNo: number,
			date: head.dateLine,
			orderNo: order.orderNumber,
			placeOfSupply: placeOfSupply(order.addresses?.delivery, homeCountry),
			amount: money(payment.amountINR),
			method: paymentMethodWords(payment.method),
			reference: payment.reference ?? payment.gateway?.reference ?? '',
			taxOnAdvance: head.taxOnAdvance,
			amountInWords: rupeesInWords(payment.amountINR),
		},
		parties: { payer: { heading: 'Received from', lines: payer } },
		signatures: { signature: 'Authorised signatory' },
	};
}

function businessBox(business: Business, heading: string) {
	const address = business.registeredAddress;
	return {
		heading,
		lines: [
			business.legalName,
			[address.line, address.city, address.pin].filter(Boolean).join(', '),
			business.gstin ? `GSTIN ${business.gstin}` : '',
		].filter(Boolean),
	};
}

/**
 * A receipt on a business's customer account: money received, not tied to one order. Its entry is kept at the day the
 * money was received; the day the paper was issued comes from the register.
 */
export function businessReceiptData(
	business: Business,
	entry: LedgerEntry,
	seller: DocumentData['seller'],
	issued: IssuedReceipt | null = null,
): DocumentData {
	const amount = Math.abs(entry.amountINR);
	const head = receiptHead(issued, dayOf(entry.at), dayOf(entry.at));
	// A split always gives at least one part, so the method is always a word (perhaps empty).
	const [method, reference] = (entry.note ?? '').split(' · ') as [string, string?];
	const number = entry.documentNumber ?? '';
	return {
		doc: 'receipt',
		title: head.title,
		number,
		date: head.date,
		seller,
		values: {
			receiptNo: number,
			date: head.dateLine,
			orderNo: 'On account',
			placeOfSupply: business.gstin
				? `${gstStateName(business.gstin.slice(0, 2)) ?? ''} (${business.gstin.slice(0, 2)})`
				: '',
			amount: money(amount),
			method: paymentMethodWords(method),
			reference: reference ?? '',
			taxOnAdvance: head.taxOnAdvance,
			amountInWords: rupeesInWords(amount),
		},
		parties: { payer: businessBox(business, 'Received from') },
		signatures: { signature: 'Authorised signatory' },
	};
}

const SIDE_ACCOUNT: Readonly<Record<LedgerEntry['side'], string>> = {
	receivable: 'Receivable from',
	payable: 'Payable to',
};

const numbersOf = (papers: readonly { number: string }[] = []): string[] => papers.map(({ number }) => number);

/**
 * A journal voucher (JV series): one set-off or its reversal, both of its entries. A negative entry lowers the
 * account it sits in: a receivable is credited, a payable debited. `setOff`: what it settled, for one entered in the
 * books: the TDS deducted with it, by us or by them, has a line of its own, and the narration names its papers.
 */
export function journalData(
	business: Business,
	entries: readonly LedgerEntry[],
	seller: DocumentData['seller'],
	setOff?: LedgerEntry['setOff'],
): DocumentData {
	const first = entries[0];
	const number = first?.documentNumber ?? '';
	const rows: DocumentRow[] = entries.map((entry) => {
		const account = `${SIDE_ACCOUNT[entry.side]} ${business.legalName}`;
		const lowers = entry.amountINR < 0;
		const amount = money(Math.abs(entry.amountINR));
		const debit = entry.side === 'receivable' ? !lowers : lowers;
		return {
			kind: 'line',
			depth: 0,
			cells: { account, debit: debit ? amount : '', credit: debit ? '' : amount },
		};
	});
	const reversed = first?.kind === 'reversal';
	// The TDS we deducted is credited and theirs debited; a reversal turns both round.
	const taxes = [
		{ account: 'TDS payable', amountINR: setOff?.tdsINR ?? 0, debit: reversed },
		{ account: 'TDS receivable', amountINR: setOff?.tdsDeducted?.amountINR ?? 0, debit: !reversed },
	];
	for (const { account, amountINR, debit } of taxes) {
		if (!amountINR) continue;
		const amount = money(amountINR);
		rows.push({
			kind: 'line',
			depth: 0,
			cells: { account, debit: debit ? amount : '', credit: debit ? '' : amount },
		});
	}
	const theirs = [...(setOff?.orders ?? []).map((order) => order.orderNumber), ...numbersOf(setOff?.openings)];
	const papers = setOff ? `${numbersOf(setOff.bills).join(', ')} against ${theirs.join(', ')}` : '';
	return {
		doc: 'journal',
		title: 'Journal voucher',
		number,
		date: first ? longDate(dayOf(first.at)) : '',
		seller,
		values: {
			voucherNo: number,
			date: first ? longDate(dayOf(first.at)) : '',
			narration: [reversed ? 'Set-off reversed' : 'Set-off', papers, first?.note].filter(Boolean).join(': '),
		},
		parties: {},
		rows,
		signatures: { preparedBy: 'Accounts', approvedBy: '' },
	};
}

/** The stock count sheet: expected and counted per SKU (expected stays blank where the counter may not see it). */
export function stockCountData(count: StockCount, seller: DocumentData['seller']): DocumentData {
	const figure = (value: number | null, soldBy: 'piece' | 'metre') =>
		value === null ? '' : formatQuantity(value, soldBy);
	return {
		doc: 'stockCount',
		title: 'Stock count sheet',
		number: count.number,
		date: longDate(dayOf(count.startedAt)),
		seller,
		values: { countNo: count.number, date: longDate(dayOf(count.startedAt)), area: count.label },
		parties: {},
		rows: count.lines.map((line, at) => ({
			kind: 'line',
			depth: 0,
			cells: {
				index: String(at + 1),
				item: [line.title, line.optionsLabel].filter(Boolean).join(' · '),
				expected: figure(line.expected, line.soldBy),
				counted: figure(line.counted, line.soldBy),
				difference: figure(line.difference, line.soldBy),
			},
			sku: line.sku,
		})),
		signatures: { countedBy: count.counterNames.join(', '), checkedBy: '' },
	};
}

/** One opening-stock load: what entered the books and at what cost (cost hidden without `stock.cost`). */
export function openingStockData(
	load: OpeningStockRecord,
	titles: ReadonlyMap<string, { title: string; soldBy: 'piece' | 'metre' }>,
	seeCost: boolean,
	seller: DocumentData['seller'],
): DocumentData {
	// Its own day, whose year its number is of; a load keyed before loads had one, the day it was keyed.
	const date = longDate(load.on ?? dayOf(load.postedAt));
	return {
		doc: 'openingStock',
		title: 'Opening stock',
		number: load.number,
		date,
		seller,
		values: { openingNo: load.number, date },
		parties: {},
		rows: load.rows.map((row, at) => {
			const fact = titles.get(row.sku);
			const soldBy = fact?.soldBy ?? 'piece';
			return {
				kind: 'line',
				depth: 0,
				cells: {
					index: String(at + 1),
					item: fact?.title ?? row.sku,
					qty: formatQuantity(row.quantity, soldBy),
					cost: seeCost ? money(soldBy === 'metre' ? row.unitCostINR * 10 : row.unitCostINR) : '',
					value: seeCost ? money(row.quantity * row.unitCostINR) : '',
				},
				sku: row.sku,
			};
		}),
		totals: seeCost ? { totals: [{ label: 'Opening value', value: money(load.totalValueINR) }] } : {},
		signatures: { preparedBy: 'Accounts' },
	};
}
