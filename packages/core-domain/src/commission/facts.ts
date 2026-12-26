import type { CommissionConditionField, CommissionSale, CommissionSaleLine } from '@saha-textile/contracts';

import type { EmptyFactOf, RuleFactValue, RuleFieldType } from '../rule-builder/conditions';

/**
 * The facts a commission condition or band reads (picture c2): the line in hand, the bill, the salesman and the month.
 * Pure; the server builds the sale from the bill, and Try it builds it the same way from real products.
 */

export const COMMISSION_FIELD_TYPES: Readonly<Record<CommissionConditionField, RuleFieldType>> = {
	'line.category': 'id',
	'line.mainCategory': 'id',
	'line.product': 'id',
	'line.taxableValue': 'money',
	'line.sellingPrice': 'money',
	'line.mrp': 'money',
	'line.discounted': 'boolean',
	'line.discountPercent': 'percent',
	'line.onSaleEvent': 'boolean',
	'line.saleEvent': 'id',
	'line.soldBy': 'text',
	'line.quantity': 'number',
	'bill.value': 'money',
	'bill.pieces': 'number',
	'bill.paidBy': 'text',
	'bill.buyerHasGstin': 'boolean',
	'bill.store': 'id',
	'salesman.designation': 'text',
	'salesman.department': 'text',
	'salesman.person': 'id',
	'salesman.monthsSinceJoining': 'number',
	'month.dayOfWeek': 'text',
	'month.saleDate': 'date',
	'month.salesmanSales': 'money',
};

/** The fields that count things: a count can't be less than 1 and still be there. */
export const COMMISSION_COUNT_FIELDS: ReadonlySet<string> = new Set(['line.quantity', 'bill.pieces']);

/** A price below MRP by more than rounding noise (sale events included). */
export function lineDiscounted(line: Pick<CommissionSaleLine, 'sellingPriceINR' | 'mrpINR'>): boolean {
	return line.mrpINR !== null && line.mrpINR - line.sellingPriceINR > 0.004;
}

/** How far below MRP a line sold, in %; 0 when it didn't. */
export function lineDiscountPercent(line: Pick<CommissionSaleLine, 'sellingPriceINR' | 'mrpINR'>): number {
	if (line.mrpINR === null || line.mrpINR <= 0 || !lineDiscounted(line)) return 0;
	return ((line.mrpINR - line.sellingPriceINR) / line.mrpINR) * 100;
}

/** The whole bill's facts: its taxable value and pieces, gift cards left out (they are not a sale). */
export interface CommissionBillFacts {
	valueINR: number;
	pieces: number;
}

export function commissionBillFacts(sale: Pick<CommissionSale, 'lines'>): CommissionBillFacts {
	const sold = sale.lines.filter((line) => !line.giftCard);
	return {
		valueINR: sold.reduce((sum, line) => sum + line.taxableINR, 0),
		pieces: sold.reduce((sum, line) => sum + line.quantity, 0),
	};
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** The day of the week of a calendar day, in English (`monday`), as the builder's list offers it. */
export function commissionWeekdayOf(day: string): string {
	return WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] as string;
}

/** Whole months from a joining day to a day (0 in the first month). */
export function wholeMonthsBetween(from: string, to: string): number {
	const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
	const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
	const months = (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
	return Math.max(0, months);
}

type LineField = Extract<CommissionConditionField, `line.${string}`>;
type SaleField = Exclude<CommissionConditionField, LineField>;

/** Every bill, salesman and month field; the compiler holds this to the full list. */
const SALE_FACTS = {
	'bill.value': (_sale, bill) => bill.valueINR,
	'bill.pieces': (_sale, bill) => bill.pieces,
	'bill.paidBy': (sale) => sale.paidBy,
	'bill.buyerHasGstin': (sale) => sale.buyerHasGstin,
	'bill.store': (sale) => sale.locationId,
	'salesman.designation': (sale) => sale.salesman.designation,
	'salesman.department': (sale) => sale.salesman.department,
	'salesman.person': (sale) => sale.salesman.employeeId,
	'salesman.monthsSinceJoining': (sale) => wholeMonthsBetween(sale.salesman.joinedOn, sale.saleDate),
	'month.dayOfWeek': (sale) => commissionWeekdayOf(sale.saleDate),
	'month.saleDate': (sale) => sale.saleDate,
	'month.salesmanSales': (sale) => sale.salesmanSalesThisMonthINR,
} satisfies Readonly<Record<SaleField, (sale: CommissionSale, bill: CommissionBillFacts) => RuleFactValue>>;

/** Every line field; the compiler holds this to the full list. */
const LINE_FACTS = {
	'line.category': (line) => line.categoryIds,
	'line.mainCategory': (line) => line.mainCategoryId,
	'line.product': (line) => line.productId,
	'line.taxableValue': (line) => line.taxableINR,
	'line.sellingPrice': (line) => line.sellingPriceINR,
	'line.mrp': (line) => line.mrpINR,
	'line.discounted': (line) => lineDiscounted(line),
	'line.discountPercent': (line) => lineDiscountPercent(line),
	'line.onSaleEvent': (line) => line.onSaleEvent,
	'line.saleEvent': (line) => line.saleEventId,
	'line.soldBy': (line) => line.soldBy,
	'line.quantity': (line) => line.quantity,
} satisfies Readonly<Record<LineField, (line: CommissionSaleLine) => RuleFactValue>>;

/**
 * The fields a line can be without: an MRP not kept, no main category, no sale event. They are the ones whose reader
 * above can answer null, and the compiler holds this list to exactly those, so a field that becomes one is added here.
 */
const CAN_BE_EMPTY: Readonly<Record<EmptyFactOf<typeof LINE_FACTS> | EmptyFactOf<typeof SALE_FACTS>, true>> = {
	'line.mainCategory': true,
	'line.mrp': true,
	'line.saleEvent': true,
};

/** Whether a line may have no value for a field: Choose by value then needs its Otherwise. */
export const commissionFactCanBeEmpty = (field: CommissionConditionField): boolean => field in CAN_BE_EMPTY;

/** The value of a field for a line of a sale. */
export function commissionFactValue(
	field: CommissionConditionField,
	sale: CommissionSale,
	bill: CommissionBillFacts,
	line: CommissionSaleLine,
): RuleFactValue {
	return field.startsWith('line.')
		? LINE_FACTS[field as LineField](line)
		: SALE_FACTS[field as SaleField](sale, bill);
}
