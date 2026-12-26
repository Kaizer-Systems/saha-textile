import type { RuleCondition, RuleConditionGroup, RuleOperator } from '@saha-textile/contracts';

import { isDateValue } from '../date-rules/values';

/**
 * The shared rule builder's conditions (Salesman and commission brief, decision S1: one builder for shipping and
 * commission). A builder names the type of each of its fields; the type decides which operators and values a
 * condition may use and how the fact is compared. Pure, and the same for every builder.
 */

/** How a field's value is compared; it decides which operators and values are allowed. */
export type RuleFieldType = 'boolean' | 'number' | 'money' | 'percent' | 'grams' | 'id' | 'text' | 'pincode' | 'date';

/** The operators each kind of field accepts, in the order the builder lists them. */
export const RULE_OPERATORS_BY_TYPE: Readonly<Record<RuleFieldType, readonly RuleOperator[]>> = {
	boolean: ['is'],
	number: ['is', 'isNot', 'moreThan', 'atLeast', 'lessThan', 'atMost', 'between'],
	money: ['is', 'isNot', 'moreThan', 'atLeast', 'lessThan', 'atMost', 'between'],
	percent: ['is', 'isNot', 'moreThan', 'atLeast', 'lessThan', 'atMost', 'between'],
	grams: ['moreThan', 'atLeast', 'lessThan', 'atMost', 'between'],
	id: ['is', 'isNot', 'isOneOf', 'isNotOneOf'],
	text: ['is', 'isNot', 'isOneOf', 'isNotOneOf'],
	pincode: ['is', 'isOneOf', 'isNotOneOf', 'startsWith', 'between'],
	// A day (ISO date): on it, on or after, on or before, or between two days (a festival).
	date: ['is', 'atLeast', 'atMost', 'between'],
};

const NUMERIC: ReadonlySet<RuleFieldType> = new Set(['number', 'money', 'percent', 'grams']);

/** What a value must look like for an operator on a field type; null when the pair isn't allowed. */
export type RuleValueShape = 'boolean' | 'number' | 'range' | 'text' | 'list' | 'textOrList' | 'date' | 'dateRange';

export function ruleValueShape(type: RuleFieldType, op: RuleOperator): RuleValueShape | null {
	if (!RULE_OPERATORS_BY_TYPE[type].includes(op)) return null;
	if (type === 'boolean') return 'boolean';
	if (type === 'date') return op === 'between' ? 'dateRange' : 'date';
	if (op === 'between') return 'range';
	if (op === 'isOneOf' || op === 'isNotOneOf') return 'list';
	if (op === 'startsWith') return 'textOrList';
	return NUMERIC.has(type) ? 'number' : 'text';
}

export function ruleValueMatchesShape(value: unknown, shape: RuleValueShape): boolean {
	switch (shape) {
		case 'boolean':
			return typeof value === 'boolean';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'range':
			return (
				Array.isArray(value) &&
				value.length === 2 &&
				value.every((v) => typeof v === 'number' && Number.isFinite(v))
			);
		case 'text':
			return typeof value === 'string' && value.trim().length > 0;
		case 'list':
			return (
				Array.isArray(value) &&
				value.length > 0 &&
				value.every((v) => typeof v === 'string' && v.trim().length > 0)
			);
		case 'textOrList':
			return ruleValueMatchesShape(value, 'text') || ruleValueMatchesShape(value, 'list');
		case 'date':
			return typeof value === 'string' && isDateValue(value, 'day');
		case 'dateRange':
			return Array.isArray(value) && value.length === 2 && value.every((v) => ruleValueMatchesShape(v, 'date'));
	}
}

/** A fact a condition or a band reads: a yes/no, a number, a text or id, the list a line belongs to, or nothing. */
export type RuleFactValue = boolean | number | string | string[] | null;

/** Of a builder's readers, the fields whose reader can answer null: a fact that may not be there (no MRP kept). */
export type EmptyFactOf<Readers extends Readonly<Record<string, (...args: never[]) => RuleFactValue>>> = {
	[F in keyof Readers]: null extends ReturnType<Readers[F]> ? F : never;
}[keyof Readers];

/** What a builder gives the shared conditions: the type of each field and how to read a field's fact. */
export interface RuleFacts<F extends string> {
	types: Readonly<Record<F, RuleFieldType>>;
	read(field: F): RuleFactValue;
}

const norm = (value: string): string => value.trim().toLowerCase();

/** True when the fact (one value, or the list a line or shopper belongs to) contains the wanted text. */
function textHas(fact: string | string[], wanted: string): boolean {
	return Array.isArray(fact) ? fact.some((item) => norm(item) === norm(wanted)) : norm(fact) === norm(wanted);
}

/**
 * Whether one condition holds. An unfinished condition (a draft) never holds, so a draft can be tried without
 * crashing; each builder's checks stop it going live.
 */
export function ruleConditionHolds<F extends string, V>(condition: RuleCondition<F, V>, facts: RuleFacts<F>): boolean {
	const { field, op, value } = condition;
	if (field === null || op === null || value === null) return false;
	const type = facts.types[field];
	const shape = ruleValueShape(type, op);
	if (shape === null || !ruleValueMatchesShape(value, shape)) return false;
	const fact = facts.read(field);
	if (fact === null) return false;

	if (type === 'boolean') return typeof fact === 'boolean' && fact === value;
	// The shape check admits only these operators for each type, and a field's facts are always of its type.
	if (NUMERIC.has(type)) return NUMBER_TESTS[op as NumberOp](fact as number, value);
	if (type === 'date') return DATE_TESTS[op as DateOp](fact as string, value);
	if (type === 'pincode') {
		const pin = (fact as string).replace(/\s+/g, '');
		return pin !== '' && PINCODE_TESTS[op as PincodeOp](pin, value);
	}
	return TEXT_TESTS[op as TextOp](fact as string | string[], value);
}

type NumberOp = 'is' | 'isNot' | 'moreThan' | 'atLeast' | 'lessThan' | 'atMost' | 'between';
type PincodeOp = 'is' | 'isOneOf' | 'isNotOneOf' | 'startsWith' | 'between';
type TextOp = 'is' | 'isNot' | 'isOneOf' | 'isNotOneOf';
type DateOp = 'is' | 'atLeast' | 'atMost' | 'between';

const NUMBER_TESTS: Record<NumberOp, (fact: number, value: unknown) => boolean> = {
	is: (fact, value) => Math.abs(fact - (value as number)) < 1e-9,
	isNot: (fact, value) => Math.abs(fact - (value as number)) >= 1e-9,
	moreThan: (fact, value) => fact > (value as number),
	atLeast: (fact, value) => fact >= (value as number),
	lessThan: (fact, value) => fact < (value as number),
	atMost: (fact, value) => fact <= (value as number),
	between: (fact, value) => {
		const [lo, hi] = value as [number, number];
		return fact >= lo && fact <= hi;
	},
};

/** ISO days compare as text. */
const DATE_TESTS: Record<DateOp, (day: string, value: unknown) => boolean> = {
	is: (day, value) => day === value,
	atLeast: (day, value) => day >= (value as string),
	atMost: (day, value) => day <= (value as string),
	between: (day, value) => {
		const [from, to] = value as [string, string];
		return day >= from && day <= to;
	},
};

const PINCODE_TESTS: Record<PincodeOp, (pin: string, value: unknown) => boolean> = {
	is: (pin, value) => pin === String(value).replace(/\s+/g, ''),
	isOneOf: (pin, value) => (value as string[]).some((v) => v.replace(/\s+/g, '') === pin),
	isNotOneOf: (pin, value) => !(value as string[]).some((v) => v.replace(/\s+/g, '') === pin),
	startsWith: (pin, value) => {
		const prefixes = Array.isArray(value) ? (value as string[]) : [value as string];
		return prefixes.some((p) => p.trim() !== '' && pin.startsWith(p.replace(/\s+/g, '')));
	},
	between: (pin, value) => {
		if (!/^\d+$/.test(pin)) return false;
		const [lo, hi] = value as [number, number];
		const n = Number(pin);
		return n >= lo && n <= hi;
	},
};

const TEXT_TESTS: Record<TextOp, (fact: string | string[], value: unknown) => boolean> = {
	is: (fact, value) => textHas(fact, value as string),
	isNot: (fact, value) => !textHas(fact, value as string),
	isOneOf: (fact, value) => (value as string[]).some((v) => textHas(fact, v)),
	isNotOneOf: (fact, value) => !(value as string[]).some((v) => textHas(fact, v)),
};

/** AND / OR over a group; an empty group is not a valid rule, so it never holds. */
export function ruleGroupHolds<F extends string, V>(group: RuleConditionGroup<F, V>, facts: RuleFacts<F>): boolean {
	if (group.items.length === 0) return false;
	const holds = (item: RuleCondition<F, V> | RuleConditionGroup<F, V>): boolean =>
		item.kind === 'group' ? ruleGroupHolds(item, facts) : ruleConditionHolds(item, facts);
	return group.join === 'all' ? group.items.every(holds) : group.items.some(holds);
}
