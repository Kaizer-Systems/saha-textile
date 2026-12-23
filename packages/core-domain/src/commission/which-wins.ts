import type { CommissionException, CommissionSettings } from '@saha-textile/contracts';

/**
 * Which rule set decides a salesman's commission on a bill (picture b2, "Which rule wins"): commission is worked out
 * only while Sales commission is on for the business and the shop's own switch is on (R3-1, the owner's note on R3-2).
 * Then, in order: the person's own exception, an exception for their designation (one for this shop before one for
 * every shop), the rule set of the shop where the bill was made. An exception may say "No commission".
 */
export interface CommissionChoice {
	/** False while the business or the shop has Sales commission off: no entries are written. */
	on: boolean;
	ruleSetId: string | null;
	via: 'off' | 'employee' | 'designation' | 'shop';
	exceptionId: string | null;
}

export interface CommissionChoiceInput {
	settings: CommissionSettings | null;
	exceptions: readonly CommissionException[];
	employeeId: string;
	designation: string;
	locationId: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function commissionRuleFor(input: CommissionChoiceInput): CommissionChoice {
	const shop = input.settings?.shops.find((s) => s.locationId === input.locationId);
	if (!input.settings?.enabled || !shop?.enabled)
		return { on: false, ruleSetId: null, via: 'off', exceptionId: null };
	const here = input.exceptions.filter((e) => e.locationId === null || e.locationId === input.locationId);
	// One for this shop wins over one for every shop.
	const best = (list: CommissionException[]) =>
		list.find((e) => e.locationId === input.locationId) ?? list.find((e) => e.locationId === null) ?? null;
	const person = best(here.filter((e) => e.target.kind === 'employee' && e.target.employeeId === input.employeeId));
	const role = input.designation.trim()
		? best(here.filter((e) => e.target.kind === 'designation' && same(e.target.designation, input.designation)))
		: null;
	const exception = person ?? role;
	if (exception)
		return {
			on: true,
			ruleSetId: exception.choice.kind === 'ruleSet' ? exception.choice.ruleSetId : null,
			via: exception === person ? 'employee' : 'designation',
			exceptionId: exception.id,
		};
	return { on: true, ruleSetId: shop.ruleSetId, via: 'shop', exceptionId: null };
}

/** Whether Sales commission is worked out at a shop now (the counter's help line). */
export function commissionOnAt(settings: CommissionSettings | null, locationId: string): boolean {
	return !!settings?.enabled && !!settings.shops.find((s) => s.locationId === locationId)?.enabled;
}
