import type { StatePayrollRules } from '@saha-textile/contracts';

/**
 * Brief 26 B8: a new payroll rules version may not switch off a leave type, or drop a penalty rule set, that something
 * still uses. A leave type is used by a penalty rule that takes it, an extra working day to come that gives it as a
 * day off, or a person's opening leave of it; a penalty set by the people it is chosen for. Each refusal names them.
 */

type State = Pick<StatePayrollRules, 'stateCode' | 'leaveTypes' | 'penaltySets'>;

export interface RulesUseFacts {
	/** People still on the books, each in their work location's State. */
	people: readonly { name: string; stateCode: string; penaltySet: string | null; openingKeys: readonly string[] }[];
	/** Leave types the extra working days still to come give as a day off, by State. */
	compOff: readonly { stateCode: string; leaveKey: string }[];
}

export type RulesInUse =
	| { kind: 'leave_type'; stateCode: string; key: string; penaltyRules: string[]; extraDays: number; opening: number }
	| { kind: 'penalty_set'; stateCode: string; key: string; people: string[] };

/** The leave types a State's rules have switched on. */
const onKeys = (state: State | undefined) =>
	new Set((state?.leaveTypes ?? []).filter((t) => t.active).map((t) => t.key));

export function rulesInUse(before: readonly State[], after: readonly State[], facts: RulesUseFacts): RulesInUse[] {
	const out: RulesInUse[] = [];
	for (const was of before) {
		const now = after.find((s) => s.stateCode === was.stateCode);
		const stillOn = onKeys(now);
		const here = facts.people.filter((p) => p.stateCode === was.stateCode);
		for (const key of onKeys(was)) {
			if (stillOn.has(key)) continue;
			const penaltyRules = (now?.penaltySets ?? []).flatMap((set) =>
				set.rules
					.filter(
						(r) =>
							r.active && r.steps.some((st) => st.action.kind === 'leave' && st.action.leaveKey === key),
					)
					.map((r) => r.name),
			);
			const extraDays = facts.compOff.filter((c) => c.stateCode === was.stateCode && c.leaveKey === key).length;
			const opening = here.filter((p) => p.openingKeys.includes(key)).length;
			if (penaltyRules.length || extraDays || opening)
				out.push({ kind: 'leave_type', stateCode: was.stateCode, key, penaltyRules, extraDays, opening });
		}
		const kept = new Set((now?.penaltySets ?? []).map((set) => set.key));
		for (const set of was.penaltySets ?? []) {
			if (kept.has(set.key)) continue;
			const people = here.filter((p) => p.penaltySet === set.key).map((p) => p.name);
			if (people.length) out.push({ kind: 'penalty_set', stateCode: was.stateCode, key: set.key, people });
		}
	}
	return out;
}

/** The refusal code for the first use found: `leave_type_in_use:<key>:<penalty rules>|<extra days>|<people>`. */
export function rulesInUseCode(use: RulesInUse): string {
	return use.kind === 'leave_type'
		? `leave_type_in_use:${use.key}:${use.penaltyRules.join(';')}|${use.extraDays}|${use.opening}`
		: `penalty_set_in_use:${use.key}:${use.people.join(';')}`;
}

/** B8: the named shifts a location's form removed that people at it still work. */
export function shiftsInUse(
	before: readonly { key: string; name: string }[],
	after: readonly { key: string }[],
	people: readonly { name: string; shiftKey: string | null }[],
): { name: string; people: string[] }[] {
	const kept = new Set(after.map((s) => s.key));
	return before
		.filter((s) => !kept.has(s.key))
		.map((s) => ({ name: s.name, people: people.filter((p) => p.shiftKey === s.key).map((p) => p.name) }))
		.filter((s) => s.people.length > 0);
}
