import { COMMISSION_FIELD_TYPES } from '@saha-textile/core-domain/commission';

import { commissionFieldKey } from './blocks';

import type {
	CommissionCondition,
	CommissionConditionField,
	CommissionConditionGroup,
	CommissionNode,
	CommissionPayWhen,
	CommissionResult,
	CommissionRuleSetBody,
} from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, string>) => string;
/** The name of a picked value (a category, a shop, a person), or the value itself when it has none. */
type LabelOf = (field: CommissionConditionField, value: string) => string;

/** Rupees as the rules hold them: "₹10,000", "₹2,500.50" (English digits in both languages). */
export function ruleRupees(value: number): string {
	return `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function amountOf(field: string, value: number): string {
	const type = COMMISSION_FIELD_TYPES[field as CommissionConditionField];
	if (type === 'money') return ruleRupees(value);
	return type === 'percent' ? `${value}%` : value.toLocaleString('en-IN');
}

function payWords(pay: CommissionPayWhen, t: Translate): string {
	if (pay.after === 'saleMonth') return t('scm_w_pay_sale_month');
	return t('scm_w_pay_days', { days: pay.days === null ? '…' : String(pay.days) });
}

function resultWords(result: CommissionResult, t: Translate): string {
	if (result.kind === 'nothing') return t('scm_w_nothing');
	if (result.kind === 'percent')
		// A rate and when it is paid read the same in both languages: "2.5%, paid 90 days after the sale".
		return `${result.percent === null ? '…' : String(result.percent)}%, ${payWords(result.pay, t)}`;
	return t(result.per === 'piece' ? 'scm_w_amount_piece' : 'scm_w_amount_line', {
		amount: result.amount === null ? '₹…' : ruleRupees(result.amount),
		pay: payWords(result.pay, t),
	});
}

function valueWords(condition: CommissionCondition, t: Translate, labelOf: LabelOf): string {
	const { field, value } = condition;
	if (!field || value === null) return '…';
	if (typeof value === 'boolean') return t(value ? 'yes' : 'no').toLocaleLowerCase();
	if (typeof value === 'number') return amountOf(field, value);
	if (typeof value === 'string') return labelOf(field, value);
	if (value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number')
		return `${amountOf(field, value[0])} ${t('ship_and_word')} ${amountOf(field, value[1])}`;
	const list = (value as string[]).map((item) => labelOf(field, item));
	return COMMISSION_FIELD_TYPES[field] === 'date' ? list.join(` ${t('ship_and_word')} `) : list.join(', ');
}

function groupWords(group: CommissionConditionGroup, t: Translate, labelOf: LabelOf, nested = false): string {
	const parts = group.items.map((item) =>
		item.kind === 'group'
			? groupWords(item, t, labelOf, true)
			: `${item.field ? t(commissionFieldKey(item.field)) : '…'} ${item.op ? t(`ship_op_${item.op}`) : '…'} ${valueWords(item, t, labelOf)}`,
	);
	const joined = parts.join(` ${t(group.join === 'all' ? 'ship_and' : 'ship_or').toLocaleLowerCase()} `);
	return nested && parts.length > 1 ? `(${joined})` : joined;
}

function nodeWords(node: CommissionNode | null, t: Translate, labelOf: LabelOf): string {
	if (node === null) return t('scm_w_no_block');
	if (node.kind === 'result') return resultWords(node.result, t);
	if (node.kind === 'if')
		return t('scm_w_if', {
			when: groupWords(node.when, t, labelOf),
			then: nodeWords(node.then, t, labelOf),
			otherwise: nodeWords(node.otherwise, t, labelOf),
		});
	const field = node.field;
	const bands = node.bands.map((band) => {
		const from = band.from === null ? '…' : field ? amountOf(field, band.from) : String(band.from);
		const to = band.to === null ? null : field ? amountOf(field, band.to) : String(band.to);
		const range =
			to === null
				? t('scm_w_band_above', { from })
				: band.from === 0
					? t('scm_w_band_under', { to })
					: t('scm_w_band_between', { from, to });
		return `${range} ${nodeWords(band.then, t, labelOf)}`;
	});
	const words = t('scm_w_bands', { field: field ? t(commissionFieldKey(field)) : '…', bands: bands.join('; ') });
	return node.otherwise
		? `${words}; ${t('scm_w_else', { otherwise: nodeWords(node.otherwise, t, labelOf) })}`
		: words;
}

/**
 * The commission rule set in plain words (picture c1, "In plain words"): written by the system from the blocks, so
 * staff can check a rule set without reading the builder. One line for what each line of the bill is worked on, the
 * steps (a step that opens with an "If" reads as two lines: the If and its Otherwise), how the lines combine with the
 * adjustments, what earns nothing, and the dates it is in force when it has any.
 */
export function commissionPlainWords(
	body: CommissionRuleSetBody,
	t: Translate,
	labelOf: LabelOf,
	day: (iso: string) => string,
): string[] {
	const lines: string[] = [t('scm_w_each_line')];
	for (const step of body.steps) {
		const node = step.node;
		if (node?.kind === 'if') {
			lines.push(
				t('scm_w_if_line', { when: groupWords(node.when, t, labelOf), then: nodeWords(node.then, t, labelOf) }),
				t('scm_w_otherwise_line', { otherwise: nodeWords(node.otherwise, t, labelOf) }),
			);
		} else lines.push(t('scm_w_step_line', { words: nodeWords(node, t, labelOf) }));
	}
	const adjust = body.adjust.map((a) =>
		t(`scm_w_adjust_${a.kind}`, {
			amount:
				(a.kind === 'roundDown' ? a.to : a.amount) === null
					? '₹…'
					: ruleRupees((a.kind === 'roundDown' ? a.to : a.amount) as number),
		}),
	);
	lines.push(
		[t(body.combine === 'highest' ? 'scm_w_combine_highest' : 'scm_w_combine_sum'), ...adjust].join('; ') + '.',
	);
	const out = [t('scm_w_out_always')];
	if (body.leavesOut.saleEventPieces) out.push(t('scm_w_out_sale_event'));
	if (body.leavesOut.discountAbovePercent !== null)
		out.push(t('scm_w_out_discount', { percent: String(body.leavesOut.discountAbovePercent) }));
	lines.push(t('scm_w_out', { list: out.join(', ') }));
	const { from, to } = body.inForce;
	if (from && to) lines.push(t('scm_w_in_force_between', { from: day(from), to: day(to) }));
	else if (from) lines.push(t('scm_w_in_force_from', { from: day(from) }));
	else if (to) lines.push(t('scm_w_in_force_to', { to: day(to) }));
	return lines;
}
