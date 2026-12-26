import type {
	CommissionBandField,
	CommissionConditionField,
	CommissionConditionValue,
	CommissionResult,
	CommissionRuleSetBody,
} from '@saha-textile/contracts';

import { checkRuleNode, idCounter, impossibleRuleCondition, type RuleIssue } from '../rule-builder/validate';
import { COMMISSION_COUNT_FIELDS, COMMISSION_FIELD_TYPES, commissionFactCanBeEmpty } from './facts';

/**
 * Checks run before a commission rule set's version can be made active (the builder's "Save and make active"; decision
 * S13: payroll.post). Errors block it; a draft can still be saved. The decision tree's checks are the shared builder's
 * (decision S1); these add commission's own: results left blank, a pay delay left empty, adjustments, the dates.
 */
export type CommissionIssueCode =
	| RuleIssue['code']
	| 'no_steps'
	| 'step_empty'
	| 'percent_missing'
	| 'amount_missing'
	| 'pay_days_missing'
	| 'adjust_amount_missing'
	| 'round_down_zero'
	| 'minimum_above_maximum'
	| 'in_force_backwards';

export interface CommissionValidation {
	issues: RuleIssue<CommissionIssueCode>[];
	canActivate: boolean;
}

export function validateCommissionRuleSet(body: CommissionRuleSetBody): CommissionValidation {
	const issues: RuleIssue<CommissionIssueCode>[] = [];
	const { seeId, duplicateIds } = idCounter();
	if (body.steps.length === 0) issues.push({ code: 'no_steps', severity: 'error', blockId: 'body', stepId: null });
	for (const step of body.steps) {
		seeId(step.id);
		if (step.node === null) {
			issues.push({ code: 'step_empty', severity: 'error', blockId: step.id, stepId: step.id });
			continue;
		}
		const checkResult = (result: CommissionResult, blockId: string): void => {
			if (result.kind === 'nothing') return;
			if (result.kind === 'percent' && result.percent === null)
				issues.push({ code: 'percent_missing', severity: 'error', blockId, stepId: step.id });
			if (result.kind === 'amount' && result.amount === null)
				issues.push({ code: 'amount_missing', severity: 'error', blockId, stepId: step.id });
			if (result.pay.after === 'days' && result.pay.days === null)
				issues.push({ code: 'pay_days_missing', severity: 'error', blockId, stepId: step.id });
		};
		checkRuleNode<CommissionConditionField, CommissionConditionValue, CommissionBandField, CommissionResult>(
			step.node,
			{
				stepId: step.id,
				types: COMMISSION_FIELD_TYPES,
				// A line step reads every field: the line's, the bill's, the salesman's and the month's.
				outOfScope: () => false,
				canBeEmpty: commissionFactCanBeEmpty,
				impossible: (type, op, value, field) =>
					impossibleRuleCondition(type, op, value, field, COMMISSION_COUNT_FIELDS),
				checkResult,
				seeId,
				issues,
			},
		);
	}
	for (const adjust of body.adjust) {
		seeId(adjust.id);
		const value = adjust.kind === 'roundDown' ? adjust.to : adjust.amount;
		if (value === null)
			issues.push({ code: 'adjust_amount_missing', severity: 'error', blockId: adjust.id, stepId: null });
		else if (adjust.kind === 'roundDown' && value <= 0)
			issues.push({ code: 'round_down_zero', severity: 'error', blockId: adjust.id, stepId: null });
	}
	const min = body.adjust.find((a) => a.kind === 'minimum');
	const max = body.adjust.find((a) => a.kind === 'maximum');
	if (
		min?.kind === 'minimum' &&
		max?.kind === 'maximum' &&
		min.amount !== null &&
		max.amount !== null &&
		min.amount > max.amount
	)
		issues.push({
			code: 'minimum_above_maximum',
			severity: 'error',
			blockId: min.id,
			stepId: null,
			params: { minimum: min.amount, maximum: max.amount },
		});
	const { from, to } = body.inForce;
	if (from !== null && to !== null && from > to)
		issues.push({
			code: 'in_force_backwards',
			severity: 'error',
			blockId: 'inForce',
			stepId: null,
			params: { from, to },
		});
	issues.push(...duplicateIds());
	return { issues, canActivate: !issues.some((i) => i.severity === 'error') };
}
