import type {
	ShippingConditionField,
	ShippingConditionValue,
	ShippingBandField,
	ShippingNode,
	ShippingResult,
	ShippingRuleSetBody,
	ShippingRuleSetUse,
	ShippingStep,
} from '@saha-textile/contracts';

import { checkRuleNode, idCounter, impossibleRuleCondition, type RuleTreeChecks } from '../rule-builder/validate';
import { SHIPPING_FIELD_TYPES, isLineField, shippingFactCanBeEmpty } from './facts';

/**
 * Checks run before a rule set can be made active (rb07). Errors block "Save and make active";
 * a draft can still be saved. Warnings are shown but never block. Each issue names the block it
 * is about, so the builder can point at it, and carries a code the admin translates.
 */
export type ShippingIssueCode =
	| 'no_steps'
	| 'step_empty'
	| 'branch_no_result'
	| 'group_empty'
	| 'condition_incomplete'
	| 'condition_operator'
	| 'condition_value'
	| 'condition_impossible'
	| 'line_fact_needs_loop'
	| 'amount_missing'
	| 'percent_missing'
	| 'percent_of_line_needs_loop'
	| 'first_further_needs_line_or_cart'
	| 'bands_field_missing'
	| 'bands_empty'
	| 'band_range'
	| 'bands_gap'
	| 'bands_overlap'
	| 'bands_uncovered'
	| 'bands_value_missing'
	| 'adjust_amount_missing'
	| 'round_up_zero'
	| 'minimum_above_maximum'
	| 'duplicate_block_id'
	| 'cant_ship_message_missing'
	| 'charge_zone_mismatch'
	| 'courier_needed';

export interface ShippingIssue {
	code: ShippingIssueCode;
	severity: 'error' | 'warning';
	/** The block the issue is about (a step, decision, band, condition, result or adjustment id). */
	blockId: string;
	/** The step it sits in; null for adjustments and whole-body issues. */
	stepId: string | null;
	params?: Record<string, string | number>;
}

export interface ShippingValidation {
	issues: ShippingIssue[];
	/** No errors: the rule set may be made active. */
	canActivate: boolean;
}

export interface ShippingValidationOptions {
	/** The shop's languages; a can't-ship message, which shoppers read, must be written in each. */
	languages?: readonly string[];
}

export function validateShippingRuleSet(
	body: ShippingRuleSetBody,
	use: ShippingRuleSetUse = 'both',
	options: ShippingValidationOptions = {},
): ShippingValidation {
	const issues: ShippingIssue[] = [];
	const { seeId, duplicateIds } = idCounter();

	if (body.steps.length === 0) issues.push({ code: 'no_steps', severity: 'error', blockId: 'body', stepId: null });

	for (const step of body.steps) {
		seeId(step.id);
		if (step.node === null) {
			issues.push({ code: 'step_empty', severity: 'error', blockId: step.id, stepId: step.id });
			continue;
		}
		checkRuleNode(step.node, stepChecks(step, issues, seeId, use));
		for (const { id, message } of cantShipMessages(step.node)) {
			const missing = (options.languages ?? ['en']).filter((code) => !(message[code] ?? '').trim());
			for (const language of missing) {
				issues.push({
					code: 'cant_ship_message_missing',
					severity: 'error',
					blockId: id,
					stepId: step.id,
					params: { language },
				});
			}
		}
	}

	const adjustById = new Map(body.adjust.map((a) => [a.kind, a] as const));
	for (const adjust of body.adjust) {
		seeId(adjust.id);
		const value =
			adjust.kind === 'roundUp' ? adjust.to : adjust.kind === 'freeAbove' ? adjust.subtotal : adjust.amount;
		if (value === null)
			issues.push({ code: 'adjust_amount_missing', severity: 'error', blockId: adjust.id, stepId: null });
		else if (adjust.kind === 'roundUp' && value <= 0)
			issues.push({ code: 'round_up_zero', severity: 'error', blockId: adjust.id, stepId: null });
	}
	const min = adjustById.get('minimum');
	const max = adjustById.get('maximum');
	if (
		min?.kind === 'minimum' &&
		max?.kind === 'maximum' &&
		min.amount !== null &&
		max.amount !== null &&
		min.amount > max.amount
	) {
		issues.push({
			code: 'minimum_above_maximum',
			severity: 'error',
			blockId: min.id,
			stepId: null,
			params: { minimum: min.amount, maximum: max.amount },
		});
	}

	issues.push(...duplicateIds());

	return { issues, canActivate: !issues.some((i) => i.severity === 'error') };
}

/** The fields that count things: a count can't be less than 1 and still be there. */
const COUNT_FIELDS: ReadonlySet<string> = new Set(['line.quantity', 'cart.units', 'cart.lines']);

/** One step's checks on the shared builder (decision S1): a line's fact needs a line or unit loop. */
function stepChecks(
	step: ShippingStep,
	issues: ShippingIssue[],
	seeId: (id: string) => void,
	use: ShippingRuleSetUse,
): RuleTreeChecks<ShippingConditionField, ShippingConditionValue, ShippingBandField, ShippingResult> {
	return {
		stepId: step.id,
		types: SHIPPING_FIELD_TYPES,
		outOfScope: (field) => isLineField(field) && step.scope === 'wholeCart',
		canBeEmpty: shippingFactCanBeEmpty,
		impossible: (type, op, value, field) => impossibleRuleCondition(type, op, value, field, COUNT_FIELDS),
		checkResult: (result, blockId) => checkResult(result, blockId, step, issues, use),
		seeId,
		issues,
	};
}

function checkResult(
	result: ShippingResult,
	blockId: string,
	step: ShippingStep,
	issues: ShippingIssue[],
	use: ShippingRuleSetUse,
): void {
	const stepId = step.id;
	const zoneOf = (charge: string): 'domestic' | 'international' =>
		charge === 'domestic' ? 'domestic' : 'international';
	const mismatch = (charge: string): void => {
		if (use !== 'both' && zoneOf(charge) !== use) {
			issues.push({
				code: 'charge_zone_mismatch',
				severity: 'warning',
				blockId,
				stepId,
				params: { charge, use },
			});
		}
	};
	switch (result.kind) {
		case 'amount':
			if (result.amount === null) issues.push({ code: 'amount_missing', severity: 'error', blockId, stepId });
			return;
		case 'percent':
			if (result.percent === null) issues.push({ code: 'percent_missing', severity: 'error', blockId, stepId });
			if (result.of === 'line' && step.scope === 'wholeCart')
				issues.push({ code: 'percent_of_line_needs_loop', severity: 'error', blockId, stepId });
			return;
		case 'productCharge':
			mismatch(result.charge);
			return;
		case 'firstAndFurther':
			if (step.scope === 'eachUnit')
				issues.push({ code: 'first_further_needs_line_or_cart', severity: 'error', blockId, stepId });
			for (const source of [result.first, result.further]) {
				if (source.from === 'fixed' && source.amount === null)
					issues.push({ code: 'amount_missing', severity: 'error', blockId, stepId });
				if (source.from === 'product') mismatch(source.charge);
			}
			return;
		case 'courierQuote':
			issues.push({ code: 'courier_needed', severity: 'warning', blockId, stepId });
			return;
		case 'free':
		case 'cantShip':
			return;
	}
}

/** Every can't-ship result under a node, with the message shoppers read. */
function cantShipMessages(node: ShippingNode | null): Array<{ id: string; message: Record<string, string> }> {
	if (node === null) return [];
	switch (node.kind) {
		case 'result':
			return node.result.kind === 'cantShip' ? [{ id: node.id, message: node.result.message }] : [];
		case 'if':
			return [...cantShipMessages(node.then), ...cantShipMessages(node.otherwise)];
		case 'bands':
			return [...node.bands.flatMap((band) => cantShipMessages(band.then)), ...cantShipMessages(node.otherwise)];
	}
}
