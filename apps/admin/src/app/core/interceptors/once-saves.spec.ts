import { HttpContext } from '@angular/common/http';

import { describe, expect, it, vi } from 'vitest';

import { eachOnce, onceFor, onceStep } from './once-saves';
import { ONCE_ITEM, ONCE_STEP, QUIET_ERRORS } from './request-flags';

describe('a press that sends several saves', () => {
	it('names each item, and hands back what each was sent as', () => {
		const rows = [{ store: 'loc_barasat' }, { store: 'loc_howrah' }];
		const sent = eachOnce(
			rows,
			({ store }) => store,
			(row, context) => [row, context.get(ONCE_ITEM), context.get(ONCE_STEP)],
		);
		expect(sent).toEqual([
			[rows[0], 'loc_barasat', false],
			[rows[1], 'loc_howrah', false],
		]);
	});

	it('sends none when two items have the same name: the second would be taken for the first', () => {
		const save = vi.fn();
		expect(() => eachOnce(['home', 'shop', 'home'], (name) => name, save)).toThrow('home, shop, home');
		expect(save).not.toHaveBeenCalled();
	});

	it('names one save by what it is about, beside what the request says already', () => {
		expect(onceFor('photo_1 photo_2').get(ONCE_ITEM)).toBe('photo_1 photo_2');
		const context = onceFor('photo_1', new HttpContext().set(QUIET_ERRORS, true));
		expect([context.get(ONCE_ITEM), context.get(QUIET_ERRORS)]).toEqual(['photo_1', true]);
	});

	it('marks a step of a longer save, beside what the request says already', () => {
		expect(onceStep().get(ONCE_STEP)).toBe(true);
		const context = onceStep(new HttpContext().set(QUIET_ERRORS, true).set(ONCE_ITEM, 'home'));
		expect([context.get(ONCE_STEP), context.get(QUIET_ERRORS), context.get(ONCE_ITEM)]).toEqual([
			true,
			true,
			'home',
		]);
	});
});
