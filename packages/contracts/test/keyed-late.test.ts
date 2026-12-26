import { describe, expect, it } from 'vitest';

import { DateLateKind, KeyedLateChip, KeyedLateQuery, KeyedLateSeenWrite } from '../src/index';

describe('Accounts › Keyed late', () => {
	it('opens on what is still to look at, everywhere the person sees, thirty lines a page', () => {
		expect(KeyedLateQuery.parse({ from: '2026-11-27', to: '2026-12-26' })).toEqual({
			from: '2026-11-27',
			to: '2026-12-26',
			chip: 'to_look_at',
			location: null,
			search: '',
			page: 1,
			pageSize: 30,
		});
	});

	it('takes one day, and refuses a period that ends before it starts or a day that isn’t one', () => {
		expect(KeyedLateQuery.safeParse({ from: '2026-12-26', to: '2026-12-26' }).success).toBe(true);
		const backwards = KeyedLateQuery.safeParse({ from: '2026-12-26', to: '2026-12-25' });
		expect(backwards.error?.issues).toMatchObject([{ message: 'period_backwards', path: ['from'] }]);
		expect(KeyedLateQuery.safeParse({ from: '2026-02-30', to: '2026-12-26' }).success).toBe(false);
	});

	it('has a chip for every kind that has a level', () => {
		expect(DateLateKind.options.every((kind) => KeyedLateChip.options.includes(kind))).toBe(true);
	});

	it('marks one line to a hundred, and nothing else', () => {
		const taken = (write: unknown) => KeyedLateSeenWrite.safeParse(write).success;
		expect(taken({ ids: ['aud_1'] })).toBe(true);
		expect([taken({ ids: [] }), taken({ ids: Array(101).fill('aud_1') })]).toEqual([false, false]);
		expect(taken({ ids: ['aud_1'], by: 'someone else' })).toBe(false);
	});
});
