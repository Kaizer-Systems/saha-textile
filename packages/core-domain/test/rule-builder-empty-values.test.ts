import type {
	CommissionBandField,
	CommissionConditionField,
	CommissionNode,
	CommissionRuleSetBody,
	CommissionSale,
	CommissionSaleLine,
	ShippingBandField,
	ShippingConditionField,
	ShippingRuleSetBody,
	ShippingSnapshotLine,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	COMMISSION_FIELD_TYPES,
	PREMADE_COMMISSION_RULE_SETS,
	commissionBillFacts,
	commissionFactCanBeEmpty,
	commissionFactValue,
	evaluateCommission,
	validateCommissionRuleSet,
} from '../src/commission/index';
import {
	PREMADE_RULE_SETS,
	SHIPPING_FIELD_TYPES,
	cartFacts,
	factValue,
	shippingFactCanBeEmpty,
	validateShippingRuleSet,
} from '../src/shipping/index';

/**
 * Choose by value on a fact that may not be there. A line without an MRP falls outside every band, so a rule set banded
 * on MRP needs an “Otherwise” before it can be made active: without one the line earns nothing and nobody is told.
 * Which fields can be missing is read from the facts themselves, for commission and for shipping.
 */

/** Every value a commission and a shipping rule set can band on; the compiler asks for a new one here. */
const COMMISSION_BANDS: Record<CommissionBandField, true> = {
	'line.taxableValue': true,
	'line.sellingPrice': true,
	'line.mrp': true,
	'line.discountPercent': true,
	'line.quantity': true,
	'bill.value': true,
	'bill.pieces': true,
	'salesman.monthsSinceJoining': true,
	'month.salesmanSales': true,
};
const SHIPPING_BANDS: Record<ShippingBandField, true> = {
	'line.quantity': true,
	'line.sellingPrice': true,
	'line.chargeableWeight': true,
	'cart.subtotal': true,
	'cart.units': true,
	'cart.lines': true,
	'cart.chargeableWeight': true,
};
const fieldsOf = <Field extends string>(record: Readonly<Record<Field, unknown>>) => Object.keys(record) as Field[];

/** The barest line and bill a sale can hold: nothing that may be left out is there. */
const bareLine: CommissionSaleLine = {
	lineId: 'l1',
	productId: 'p_1',
	title: 'Cotton saree',
	categoryIds: [],
	mainCategoryId: null,
	soldBy: 'piece',
	quantity: 1,
	taxableINR: 1_000,
	sellingPriceINR: 1_050,
	mrpINR: null,
	onSaleEvent: false,
	saleEventId: null,
	giftCard: false,
	returnWindowDays: null,
};
const SALE: CommissionSale = {
	saleDate: '2026-12-26',
	locationId: 'loc_mad',
	paidBy: [],
	buyerHasGstin: false,
	lines: [bareLine],
	salesman: { employeeId: 'emp_sohini', designation: '', department: '', joinedOn: '2025-04-01' },
	salesmanSalesThisMonthINR: 0,
	returnWindowDays: 7,
};

const onePercent = (id: string): CommissionNode => ({
	kind: 'result',
	id,
	result: { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } },
});
const bodyOf = (...steps: CommissionRuleSetBody['steps']): CommissionRuleSetBody => ({
	steps,
	combine: 'sum',
	adjust: [],
	leavesOut: { saleEventPieces: false, discountAbovePercent: null },
	inForce: { from: null, to: null },
});
/** One step, “By value” over a field: every value from ₹0 up has its band. */
const commissionBands = (field: CommissionBandField, otherwise = false): CommissionRuleSetBody =>
	bodyOf(
		{ id: 'step-1', scope: 'eachLine', node: onePercent('flat') },
		{
			id: 'step-2',
			scope: 'eachLine',
			node: {
				kind: 'bands',
				id: 'by-value',
				field,
				bands: [
					{ id: 'low', from: 0, to: 1_000, then: onePercent('r-low') },
					{ id: 'high', from: 1_000, to: null, then: onePercent('r-high') },
				],
				otherwise: otherwise ? { kind: 'result', id: 'none', result: { kind: 'nothing' } } : null,
			},
		},
	);
const shippingBands = (field: ShippingBandField): ShippingRuleSetBody => ({
	steps: [
		{
			id: 'step-1',
			scope: field.startsWith('line.') ? 'eachLine' : 'wholeCart',
			combine: 'sum',
			node: {
				kind: 'bands',
				id: 'by-value',
				field,
				bands: [
					{
						id: 'all',
						from: 0,
						to: null,
						then: { kind: 'result', id: 'r', result: { kind: 'amount', amount: 60, per: 'once' } },
					},
				],
				otherwise: null,
			},
		},
	],
	adjust: [],
});

describe('Choose by value on a fact a line can be without', () => {
	it('keeps a rule set banded on MRP from going live without an Otherwise, and names the step', () => {
		expect(validateCommissionRuleSet(commissionBands('line.mrp'))).toEqual({
			canActivate: false,
			issues: [
				{
					code: 'bands_value_missing',
					severity: 'error',
					blockId: 'by-value',
					stepId: 'step-2',
					params: { field: 'line.mrp' },
				},
			],
		});
		// What it keeps from happening: a ₹1,000 line without an MRP takes the first step's 1% and nothing from the bands.
		const worked = evaluateCommission(commissionBands('line.mrp'), SALE);
		expect(worked).toMatchObject({ status: 'noResult', totalINR: 10, noResult: [{ stepId: 'step-2' }] });
	});

	it('takes it once it has an Otherwise, even one that earns nothing: then somebody chose that', () => {
		expect(validateCommissionRuleSet(commissionBands('line.mrp', true))).toEqual({ canActivate: true, issues: [] });
		expect(evaluateCommission(commissionBands('line.mrp', true), SALE).status).toBe('worked');
	});

	it('asks once, for the Otherwise that answers for both, when the bands also stop short', () => {
		const body = commissionBands('line.mrp');
		const node = body.steps[1]?.node;
		if (node?.kind !== 'bands') throw new Error('expected bands');
		node.bands.pop();
		expect(validateCommissionRuleSet(body).issues.map((issue) => issue.code)).toEqual(['bands_value_missing']);
	});

	it('finds the bands wherever they sit: inside a condition, a band or an Otherwise', () => {
		const inner = (id: string): CommissionNode => ({
			kind: 'bands',
			id,
			field: 'line.mrp',
			bands: [{ id: `${id}-all`, from: 0, to: null, then: onePercent(`${id}-r`) }],
			otherwise: null,
		});
		const body = bodyOf({
			id: 'step-1',
			scope: 'eachLine',
			node: {
				kind: 'if',
				id: 'silk',
				when: {
					kind: 'group',
					id: 'when',
					join: 'all',
					items: [{ kind: 'condition', id: 'c', field: 'line.discounted', op: 'is', value: true }],
				},
				then: inner('in-then'),
				otherwise: {
					kind: 'bands',
					id: 'outer',
					field: 'line.quantity',
					bands: [{ id: 'few', from: 0, to: 5, then: inner('in-band') }],
					otherwise: inner('in-otherwise'),
				},
			},
		});
		expect(validateCommissionRuleSet(body).issues.map((issue) => [issue.code, issue.blockId])).toEqual([
			['bands_value_missing', 'in-then'],
			['bands_value_missing', 'in-band'],
			['bands_value_missing', 'in-otherwise'],
		]);
	});

	it('asks for it on MRP alone: every other value commission can band on is always there', () => {
		const asked = fieldsOf(COMMISSION_BANDS).filter(
			(field) => !validateCommissionRuleSet(commissionBands(field)).canActivate,
		);
		expect(asked).toEqual(['line.mrp']);
	});

	it('asks for it on no shipping value: each can be banded on without an Otherwise', () => {
		for (const field of fieldsOf(SHIPPING_BANDS))
			expect(validateShippingRuleSet(shippingBands(field)).issues, field).toEqual([]);
	});

	it('lets every pre-made rule set through, commission and shipping', () => {
		for (const set of PREMADE_COMMISSION_RULE_SETS)
			expect(validateCommissionRuleSet(set.body), set.key).toEqual({ canActivate: true, issues: [] });
		for (const set of PREMADE_RULE_SETS) {
			const check = validateShippingRuleSet(set.body, set.use);
			expect(check.canActivate, set.key).toBe(true);
			expect(check.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
		}
	});
});

describe('which facts can be missing', () => {
	it('commission: the ones a bare line answers with nothing', () => {
		for (const field of fieldsOf<CommissionConditionField>(COMMISSION_FIELD_TYPES))
			expect(commissionFactCanBeEmpty(field), field).toBe(
				commissionFactValue(field, SALE, commissionBillFacts(SALE), bareLine) === null,
			);
	});

	it('shipping: the ones a bare cart answers with nothing; a line without a weight weighs 0 g', () => {
		const line: ShippingSnapshotLine = {
			lineId: 'l1',
			productId: 'p_1',
			categoryIds: [],
			mainCategoryId: null,
			mainCategoryAncestorIds: [],
			freeShipping: false,
			units: 1,
			sellingPriceINR: 1_050,
			mrpINR: null,
			onSaleEvent: false,
			soldBy: 'piece',
			madeToOrder: false,
			chargeableWeightGrams: null,
			charges: { domestic: 0, internationalFirst: 0, internationalFurther: 0 },
		};
		const snapshot = {
			lines: [line],
			delivery: { country: 'IN', state: null, pincode: null },
			shopper: { signedIn: false, groups: [], firstOrder: false },
		};
		const scope = { snapshot, cart: cartFacts(snapshot), zone: 'domestic' as const, line, lineUnits: 1 };
		for (const field of fieldsOf<ShippingConditionField>(SHIPPING_FIELD_TYPES))
			expect(shippingFactCanBeEmpty(field), field).toBe(factValue(field, scope) === null);
		expect(factValue('line.chargeableWeight', scope)).toBe(0);
	});
});
