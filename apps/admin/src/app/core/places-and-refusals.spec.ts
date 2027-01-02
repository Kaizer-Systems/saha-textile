import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from './accounts/shipped-words.testing';
import { refusalKey } from './admin-users/refusals';
import { worksAtRows } from './locations/locations.gateway';
import { transferProblem } from './transfers/transfers.gateway';

/** Where a record may be made, and refusals of people, roles and transfers in the reader's words. */

const refused = (code: string, params: object = {}) => ({
	error: { error: { message: code, issues: [{ code, message: code, params }] } },
});

describe('the locations a record can be made at', () => {
	it('are the open ones the reader works at, not one they can only look at', () => {
		const rows = [
			{ id: 'loc_a', active: true },
			{ id: 'loc_b', active: true, lookOnly: true },
			{ id: 'loc_c', active: false },
		];
		expect(worksAtRows(rows).map((row) => row.id)).toEqual(['loc_a']);
	});
});

describe('a refusal of the people and roles screens', () => {
	it('has its own words when its code is known, and keeps the server’s sentence otherwise', () => {
		expect(refusalKey(refused('last_administrator'))).toBe('ur_refused_last_administrator');
		expect(refusalKey(refused('something_else'))).toBeNull();
		expect(refusalKey(new Error('offline'))).toBeNull();
	});

	it.each(['en', 'bn'] as const)('says each reason a PIN is refused for in its own words (%s)', (lang) => {
		const said = shippedWords(lang, /^ur_refused_pin_/);
		const sentences = ['shape', 'repeated', 'sequential', 'denylisted'].map(
			(why) => said[refusalKey(refused(`pin_${why}`)) ?? ''],
		);
		expect(new Set(sentences).size).toBe(4);
		for (const sentence of sentences) expect(sentence).toMatch(/^.{20,}[.।]$/);
	});
});

describe('a transfer refused for too little stock', () => {
	it('writes metres free at the sender with their unit', () => {
		const translate = vi.fn((key: string, values?: object) => `${key}:${JSON.stringify(values)}`);
		expect(
			transferProblem(refused('transfer_not_enough_stock:SKU-9', { freeQty: 25, soldBy: 'metre' }), {
				translate,
			} as never),
		).toEqual({
			key: 'tr_problem_transfer_not_enough_here',
			params: { free: 'unit_metres:{"value":"2.5"}', soldBy: 'metre', sku: 'SKU-9' },
		});
	});
});
