import type {
	ShippingCondition,
	ShippingConditionField,
	ShippingConditionGroup,
	ShippingOperator,
} from '@saha-textile/contracts';

import {
	RULE_OPERATORS_BY_TYPE,
	ruleConditionHolds,
	ruleGroupHolds,
	ruleValueMatchesShape,
	ruleValueShape,
	type RuleFacts,
} from '../rule-builder/conditions';
import { SHIPPING_FIELD_TYPES, factValue, type ShippingEvalScope, type ShippingFieldType } from './facts';

/**
 * Shipping's conditions on the shared rule builder (decision S1): its fields' types and its facts; the operators,
 * values and comparisons are the shared builder's.
 */

/** The operators each kind of shipping field accepts, in the order the builder lists them. */
export const SHIPPING_OPERATORS_BY_TYPE: Readonly<Record<ShippingFieldType, readonly ShippingOperator[]>> =
	RULE_OPERATORS_BY_TYPE;

/** What a value must look like for an operator on a field type; null when the pair isn't allowed. */
export type ShippingValueShape = 'boolean' | 'number' | 'range' | 'text' | 'list' | 'textOrList';

export function valueShape(type: ShippingFieldType, op: ShippingOperator): ShippingValueShape | null {
	// A shipping field is never a date, so its shapes are the shared builder's first six.
	return ruleValueShape(type, op) as ShippingValueShape | null;
}

export function valueMatchesShape(value: unknown, shape: ShippingValueShape): boolean {
	return ruleValueMatchesShape(value, shape);
}

/** A scope's facts as the shared builder reads them. */
export function shippingFacts(scope: ShippingEvalScope): RuleFacts<ShippingConditionField> {
	return { types: SHIPPING_FIELD_TYPES, read: (field) => factValue(field, scope) };
}

/**
 * Whether one condition holds. An unfinished condition (a draft) never holds, so a draft can be
 * tried without crashing; `validateShippingRuleSet` stops it going live.
 */
export function conditionHolds(condition: ShippingCondition, scope: ShippingEvalScope): boolean {
	return ruleConditionHolds(condition, shippingFacts(scope));
}

/** AND / OR over a group; an empty group is not a valid rule, so it never holds. */
export function groupHolds(group: ShippingConditionGroup, scope: ShippingEvalScope): boolean {
	return ruleGroupHolds(group, shippingFacts(scope));
}
