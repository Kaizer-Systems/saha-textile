import {
	type CounterExchangeWrite,
	type CounterSaleWrite,
	formatPhoneNumber,
	type Order,
	type OrderBuyer,
	type OrderPayment,
} from '@saha-textile/contracts';
import { buyerPhoneFrom, istDay, type PhoneReadingPort, roundMoney } from '@saha-textile/core-domain';

/** The order key of a counter bill: the key its screen made (`FormKey`), unique among orders (`ONCE_PER`). */
export const counterSaleKey = (requestKey: string): string => `counter:${requestKey}`;

/** A counter bill's phone as a person reads it: the number with its country's code, or the text that can't be read as one. */
export function phoneOf(buyer: Pick<OrderBuyer, 'mobile' | 'mobileAsTyped'> | null | undefined): string {
	return buyer?.mobile ? formatPhoneNumber(buyer.mobile) : (buyer?.mobileAsTyped ?? '');
}

/** A phone typed at the counter as a bill keeps it: the number read from it, or the text when it can't be read as one. */
export const buyerPhoneOf = (phones: PhoneReadingPort, typed: string) =>
	buyerPhoneFrom(typed, (text) => phones.numberOf(text) ?? '');

/** A list as text whatever its order, to compare two of them. */
const listed = (rows: readonly (readonly unknown[])[]): string =>
	JSON.stringify(
		rows.map((row) => row.map((part) => String(part ?? ''))).sort((a, b) => (a.join() < b.join() ? -1 : 1)),
	);

/** What each item of a leaf's bill came to: a set's own row holds no money, the rows under it do. */
const amountOf = (order: Order, line: Order['lines'][number]): number =>
	roundMoney(
		order.lines
			.filter((row) => row === line || row.parentLineId === line.lineId)
			.reduce((sum, row) => sum + row.lineTotalINR, 0),
	);

/** The leaf a bill was entered from, and its day (every bill is kept with one); the same for every bill from no leaf. */
const leafOf = (order: Order): string => {
	const { paperBookId, paperLeaf } = order.history[0]?.detail ?? {};
	return paperBookId ? [paperBookId, paperLeaf, istDay(order.createdAt as string)].join() : '';
};

/**
 * Whether a counter bill already made is the one this write asks for: the same shop, items, total, buyer, salesman and
 * payments, and for one from a paper book the same leaf, day and prices. A person who changes the bill after an answer
 * that never came is told about the bill already there, never answered as if it were the changed one.
 */
export function isSameSale(
	write: CounterSaleWrite,
	order: Order,
	payments: readonly OrderPayment[],
	phones: PhoneReadingPort,
): boolean {
	return (
		order.shipsFromLocationId === write.locationId &&
		Math.abs(order.totalINR - write.expectedTotalINR) <= 0.005 &&
		order.salesman?.employeeId === write.salesmanEmployeeId &&
		(order.buyer?.gstin ?? '') === write.buyer.gstin &&
		phoneOf(order.buyer) === phoneOf(buyerPhoneOf(phones, write.buyer.phone)) &&
		(!write.buyer.name || order.buyer?.name === write.buyer.name) &&
		leafOf(order) === (write.paper ? [write.paper.bookId, Number(write.paper.leaf), write.paper.day].join() : '') &&
		// A set's own pieces are rows under it (`parentLineId`): the write names the set. Only a leaf's lines bring a price.
		listed(
			order.lines
				.filter((l) => !l.parentLineId)
				.map((l) => [l.productId, l.variationId, l.quantity, write.paper && amountOf(order, l)]),
		) === listed(write.lines.map((l) => [l.productId, l.variationId, l.quantity, l.priceINR])) &&
		listed(payments.map((p) => [p.method, p.amountINR, p.reference])) ===
			listed(write.payments.map((p) => [p.method, p.amountINR, p.reference]))
	);
}

/** Whether an exchange already made took back the same pieces, to the same places, for the same figures. */
export function isSameExchange(
	write: CounterExchangeWrite,
	made: NonNullable<Order['counterExchanges']>[number],
): boolean {
	return (
		listed(made.back.map((b) => [b.lineId, b.quantity, b.goes])) ===
			listed(write.back.map((b) => [b.lineId, b.quantity, b.goes])) &&
		(made.saleOrderId !== null) === write.out.length > 0 &&
		Math.abs(made.outINR - (write.out.length ? write.expectedOutINR : 0)) <= 0.005
	);
}
