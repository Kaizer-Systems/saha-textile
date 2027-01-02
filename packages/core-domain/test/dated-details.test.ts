import type { DetailRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	detailFields,
	detailOn,
	changedDetails,
	detailsAfter,
	detailsSaved,
	detailsToCome,
	detailsWithout,
	withDetailsOf,
} from '../src/details/dated-details';

/**
 * Names and addresses by the day they hold from ("When a detail changes", approved 31 Dec 2026): which row a paper of a
 * day reads, what a change and a typing mistake write, and that nothing written later reaches an issued paper.
 */
type Names = DetailRow & { legalName: string };
const row = (legalName: string, over: Partial<Names> = {}): Names => ({
	id: legalName,
	from: null,
	recordedAt: '2026-04-01T05:00:00.000Z',
	recordedBy: null,
	kind: 'first',
	reason: null,
	legalName,
	...over,
});
let ids = 0;
const writer = (now: string) => ({ by: 'adm_1', now: new Date(now), newId: () => `row_${++ids}` });
const names = (rows: readonly Names[], day: string, known: string) => detailOn(rows, { day, known })?.legalName;

describe('the details that hold on a day', () => {
	const old = row('Old Name');
	const renamed = row('New Name', { from: '2026-12-01', recordedAt: '2026-12-10T05:00:00.000Z', kind: 'day' });
	const rows = [old, renamed];

	it('reads the row of the paper’s own day, among those recorded before the paper was issued', () => {
		expect(names(rows, '2026-11-30', '2026-12-31T05:00:00.000Z')).toBe('Old Name');
		expect(names(rows, '2026-12-01', '2026-12-31T05:00:00.000Z')).toBe('New Name');
		// Issued on 5 December, before anybody had written the change down: it stays as it was issued.
		expect(names(rows, '2026-12-05', '2026-12-05T05:00:00.000Z')).toBe('Old Name');
		// A leaf of 5 December typed in on the 12th takes the name of its day.
		expect(names(rows, '2026-12-05', '2026-12-12T05:00:00.000Z')).toBe('New Name');
	});

	it('lets the last of two rows of one day stand, and nothing recorded later reach a paper issued between them', () => {
		const slip = row('New Names', { from: '2026-12-01', recordedAt: '2026-12-20T05:00:00.000Z', kind: 'slip' });
		const all = [...rows, slip];
		expect(names(all, '2026-12-15', '2026-12-15T05:00:00.000Z')).toBe('New Name');
		expect(names(all, '2026-12-21', '2026-12-21T05:00:00.000Z')).toBe('New Names');
		expect(names([slip, old, renamed], '2026-12-21', '2026-12-21T05:00:00.000Z')).toBe('New Names');
		// Read before the first row was written down: nothing older is known, so the first row holds.
		expect(names(all, '2025-01-01', '2025-01-01T05:00:00.000Z')).toBe('Old Name');
		expect(detailOn([], { day: '2026-12-01', known: '2026-12-01T05:00:00.000Z' })).toBeNull();
	});

	it('shows a record with the details of today, so a row for a later day takes over by itself', () => {
		const next = row('Next Name', { from: '2027-04-01', recordedAt: '2026-12-31T05:00:00.000Z', kind: 'day' });
		const company = { legalName: 'as saved', kind: 'private_limited' };
		const on = (now: string) => withDetailsOf(company, [...rows, next], new Date(now));
		// 31 March, 11:59 pm in India, and a minute later.
		expect(on('2027-03-31T18:29:00.000Z')).toEqual({ legalName: 'New Name', kind: 'private_limited' });
		expect(on('2027-03-31T18:30:00.000Z')).toEqual({ legalName: 'Next Name', kind: 'private_limited' });
		expect(withDetailsOf(company, undefined, new Date())).toBe(company);
		expect(withDetailsOf(company, [], new Date())).toBe(company);
		expect(detailFields(next)).toEqual({ legalName: 'Next Name' });
	});

	it('lists what is still to come, the nearest first', () => {
		const april = row('April', { from: '2027-04-01' });
		const march = row('March', { from: '2027-03-01' });
		const marchAgain = row('March again', { from: '2027-03-01', recordedAt: '2026-05-01T05:00:00.000Z' });
		expect(detailsToCome([april, old, marchAgain, march], '2026-12-31').map((r) => r.id)).toEqual([
			'March',
			'March again',
			'April',
		]);
		expect(detailsToCome([march, april], '2026-12-31').map((r) => r.id)).toEqual(['March', 'April']);
		expect(detailsToCome([april], '2027-04-01')).toEqual([]);
	});
});

describe('the rows after a change', () => {
	const facts = {
		present: { legalName: 'Old Name' },
		next: { legalName: 'New Name' },
		madeAt: '2026-04-01T05:00:00.000Z',
	};
	const day = (on: string, reason = '') => ({ kind: 'day' as const, on, reason, putRight: [] });
	const slip = { kind: 'slip' as const, on: null, reason: 'A letter was missing', putRight: [] };

	it('writes down what was there, then the change with its day, who, when and why', () => {
		const made = detailsAfter<Names>(
			[],
			facts,
			day('2026-12-01', 'Certificate of 1 December'),
			writer('2026-12-31T10:40:00.000Z'),
		);
		expect(made).toEqual({
			rows: [
				{
					legalName: 'Old Name',
					id: expect.any(String),
					from: null,
					recordedAt: '2026-04-01T05:00:00.000Z',
					recordedBy: null,
					kind: 'first',
					reason: null,
				},
				{
					legalName: 'New Name',
					id: expect.any(String),
					from: '2026-12-01',
					recordedAt: '2026-12-31T10:40:00.000Z',
					recordedBy: 'adm_1',
					kind: 'day',
					reason: 'Certificate of 1 December',
				},
			],
		});
	});

	it('gives a typing mistake the day of the row it puts right, also while another name is still to come', () => {
		const held = [
			row('Old Name'),
			row('Nwe Name', { from: '2026-12-01', recordedAt: '2026-12-01T05:00:00.000Z', kind: 'day' }),
			row('Next Name', { from: '2027-04-01', recordedAt: '2026-12-02T05:00:00.000Z', kind: 'day' }),
		];
		const made = detailsAfter(held, facts, slip, writer('2026-12-31T10:40:00.000Z'));
		const rows = 'rows' in made ? made.rows : [];
		expect(rows).toHaveLength(4);
		expect(rows[3]).toMatchObject({
			legalName: 'New Name',
			from: '2026-12-01',
			kind: 'slip',
			reason: 'A letter was missing',
		});
		expect(names(rows, '2026-12-31', '2026-12-31T10:40:00.000Z')).toBe('New Name');
		expect(names(rows, '2026-12-05', '2026-12-05T05:00:00.000Z')).toBe('Nwe Name');
		expect(names(rows, '2027-04-01', '2027-04-01T05:00:00.000Z')).toBe('Next Name');
	});

	it('reaches the issued papers that were ticked, and no other', () => {
		const ticked = { ...slip, putRight: ['deliveryChallan:dc_1'] };
		const made = detailsAfter<Names>([], facts, ticked, writer('2026-12-31T10:40:00.000Z'));
		const rows = 'rows' in made ? made.rows : [];
		const paper = { day: '2026-12-30', known: '2026-12-30T05:00:00.000Z' };
		expect(detailOn(rows, { ...paper, paper: 'deliveryChallan:dc_1' })?.legalName).toBe('New Name');
		expect(detailOn(rows, { ...paper, paper: 'taxInvoice:ti_1' })?.legalName).toBe('Old Name');
		expect(detailOn(rows, paper)?.legalName).toBe('Old Name');
		expect(detailFields(rows[1] as Names)).toEqual({ legalName: 'New Name' });
	});

	it('refuses a day before the present details began, and takes that same day', () => {
		const held = [
			row('Old Name'),
			row('Second', { from: '2026-12-10', recordedAt: '2026-12-10T05:00:00.000Z', kind: 'day' }),
		];
		const at = writer('2026-12-31T10:40:00.000Z');
		expect(detailsAfter(held, facts, day('2026-12-09'), at)).toEqual({
			problem: 'detail_day_before_last',
			since: '2026-12-10',
		});
		const same = detailsAfter(held, facts, day('2026-12-10'), at);
		expect('rows' in same && names(same.rows, '2026-12-31', '2026-12-31T10:40:00.000Z')).toBe('New Name');
		// The first details have held since ever: any day may follow them, and no reason is kept as none.
		const first = detailsAfter<Names>([], facts, day('2020-01-01'), at);
		expect('rows' in first && first.rows[1]).toMatchObject({ from: '2020-01-01', reason: null });
	});
});

describe('what a save of the details writes', () => {
	const madeAt = '2026-04-01T05:00:00.000Z';
	const facts = (present: string, next: string) => ({
		present: { legalName: present },
		next: { legalName: next },
		madeAt,
	});
	const at = writer('2026-12-31T10:40:00.000Z');
	const on = (day: string) => ({ kind: 'day' as const, on: day, reason: '', putRight: [] });

	it('only replaces them while no paper carries them, and writes nothing down when nothing changed', () => {
		expect(detailsSaved<Names>(undefined, facts('Old Name', 'New Name'), null, at)).toEqual({
			rows: undefined,
			shown: { legalName: 'New Name' },
		});
		expect(detailsSaved<Names>([], facts('Old Name', ' Old Name'), on('2026-12-31'), at)).toEqual({
			rows: undefined,
			shown: { legalName: ' Old Name' },
		});
		const held = [row('Old Name')];
		expect(detailsSaved(held, facts('Old Name', 'Old Name'), null, at)).toEqual({
			rows: held,
			shown: { legalName: 'Old Name' },
		});
	});

	it('shows the new ones from their day on, and the present ones until then', () => {
		const later = detailsSaved<Names>(undefined, facts('Old Name', 'New Name'), on('2027-04-01'), at);
		expect(later).toMatchObject({
			shown: { legalName: 'Old Name' },
			rows: [{ from: null }, { from: '2027-04-01' }],
		});
		const today = detailsSaved<Names>(undefined, facts('Old Name', 'New Name'), on('2026-12-31'), at);
		expect(today).toMatchObject({ shown: { legalName: 'New Name' } });
		// Where rows are kept already, a save without an answer puts the last one right.
		expect(detailsSaved([row('Old Name')], facts('Old Name', 'New Name'), null, at)).toMatchObject({
			shown: { legalName: 'New Name' },
			rows: [{ kind: 'first' }, { kind: 'slip', from: null, reason: null }],
		});
	});

	it('refuses a day before the present ones began', () => {
		const held = [row('Old Name'), row('Second', { from: '2026-12-10', kind: 'day' })];
		expect(detailsSaved(held, facts('Second', 'New Name'), on('2026-12-01'), at)).toEqual({
			problem: 'detail_day_before_last',
			since: '2026-12-10',
		});
	});

	it('names what changed, whatever it is made of', () => {
		const was = { name: 'Hatibagan', city: 'Kolkata', registration: null, address: { line: '1 Road' } };
		expect(changedDetails(was, { ...was, city: 'Kolkata ', registration: 'reg_1' })).toEqual(['registration']);
		expect(changedDetails(was, { ...was, address: { line: '2 Road' } })).toEqual(['address']);
		expect(changedDetails({ city: '' }, { city: undefined, pan: null })).toEqual([]);
	});
});

describe('taking back a row that hasn’t begun', () => {
	const held = [row('Old Name'), row('Next Name', { from: '2027-04-01', kind: 'day' })];

	it('takes it out before its day, and leaves it from that day on', () => {
		expect(detailsWithout(held, 'Next Name', '2027-03-31')).toEqual({ rows: [held[0]], undone: held[1] });
		expect(detailsWithout(held, 'Next Name', '2027-04-01')).toEqual({ problem: 'detail_has_begun' });
		expect(detailsWithout(held, 'Old Name', '2027-03-31')).toEqual({ problem: 'detail_has_begun' });
		expect(detailsWithout(held, 'gone', '2027-03-31')).toEqual({ problem: 'detail_row_unknown' });
	});
});
