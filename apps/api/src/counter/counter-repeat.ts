import type { CounterExchangeWrite, CounterSaleWrite, Order, OrderPayment } from '@saha-textile/contracts';

/** The order key of a counter bill: the key its screen made (`FormKey`), unique among orders (`ONCE_PER`). */
export const counterSaleKey = (requestKey: string): string => `counter:${requestKey}`;

/** A buyer's mobile as typed at the counter, or as a number with its country code. */
export function phoneOf(mobile: string | { countryCallingCode: string; number: string } | null | undefined): string {
	if (!mobile) return '';
	return typeof mobile === 'string' ? mobile : `+${mobile.countryCallingCode} ${mobile.number}`;
}

/** A list as text whatever its order, to compare two of them. */
const listed = (rows: readonly (readonly unknown[])[]): string =>
	JSON.stringify(
		rows.map((row) => row.map((part) => String(part ?? ''))).sort((a, b) => (a.join() < b.join() ? -1 : 1)),
	);

/**
 * Whether a counter bill already made is the one this write asks for: the same shop, items, total, buyer, salesman and
 * payments. A person who changes the bill after an answer that never came is told about the bill already there, never
 * answered as if it were the changed one.
 */
export function isSameSale(write: CounterSaleWrite, order: Order, payments: readonly OrderPayment[]): boolean {
	return (
		order.shipsFromLocationId === write.locationId &&
		Math.abs(order.totalINR - write.expectedTotalINR) <= 0.005 &&
		order.salesman?.employeeId === write.salesmanEmployeeId &&
		(order.buyer?.gstin ?? '') === write.buyer.gstin &&
		phoneOf(order.buyer?.mobile) === write.buyer.phone &&
		(!write.buyer.name || order.buyer?.name === write.buyer.name) &&
		// A set's own pieces are rows under it (`parentLineId`): the write names the set.
		listed(order.lines.filter((l) => !l.parentLineId).map((l) => [l.productId, l.variationId, l.quantity])) ===
			listed(write.lines.map((l) => [l.productId, l.variationId, l.quantity])) &&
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
