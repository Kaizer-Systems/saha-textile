import { describe, expect, it, vi } from 'vitest';

import { askUndo } from './document-undo';

import type { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import type { TranslocoService } from '@jsverse/transloco';

/** An undo's refusal in the pop-up: the sentence with its figures written as the screens write theirs. */

const WORDS: Record<string, string> = {
	undo_problem_advance_undo_taken_back: '{{taken}} has been taken back already.',
	undo_problem_employee_advance_in_run: 'The payroll for {{month}} takes {{asked}}.',
	undo_problem_pieces_sold_since: 'Only {{left}} of it is left.',
	unit_metres: '{{value}} m',
	undo_problem_failed: 'It could not be undone.',
};
const transloco = {
	getActiveLang: () => 'en',
	translate: (key: string, params: Record<string, unknown> = {}) =>
		(WORDS[key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params[name])),
} as unknown as TranslocoService;

/** The API's refusal of an undo with its code and figures, as the pop-up says it. */
async function said(code: string, params: Record<string, string | number> = {}): Promise<string> {
	const error = {
		status: 400,
		error: { error: { code: 'validation_failed', issues: [{ code, message: code, params }] } },
	};
	let sentence = '';
	const start = vi.fn();
	const modals = {
		open: () => ({
			componentInstance: { start },
			result: Promise.resolve().then(() =>
				start.mock.calls[0]?.[0].act('Entered twice').catch((shown: { error: { message: string } }) => {
					sentence = shown.error.message;
					throw shown;
				}),
			),
		}),
	} as unknown as NgbModal;
	const act = vi.fn(async () => {
		throw error;
	});
	expect(await askUndo(modals, transloco, { title: 't', body: 'b', act })).toBe(false);
	expect(act).toHaveBeenCalledWith('Entered twice');
	return sentence;
}

describe('an undo refused with figures', () => {
	it('writes rupees and a month as the screens do, never the code’s own numbers', async () => {
		expect(await said('advance_undo_taken_back', { takenINR: 2_000 })).toBe('₹2,000 has been taken back already.');
		expect(await said('employee_advance_in_run', { month: '2026-12', askedINR: 1_000 })).toBe(
			'The payroll for December 2026 takes ₹1,000.',
		);
	});

	it('writes a quantity in the unit it is sold by: tenths of a metre as metres, pieces as they are', async () => {
		expect(await said('pieces_sold_since', { leftQty: 25, soldBy: 'metre' })).toBe('Only 2.5 m of it is left.');
		expect(await said('pieces_sold_since', { leftQty: 25, soldBy: 'piece' })).toBe('Only 25 of it is left.');
	});

	it('falls back on the general words for a code it has none for', async () => {
		expect(await said('something_new')).toBe('It could not be undone.');
	});
});
