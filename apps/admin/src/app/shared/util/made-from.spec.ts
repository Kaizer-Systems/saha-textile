import { describe, expect, it } from 'vitest';

import { MadeFrom } from './made-from';

const FIRST = '2026-12-31T10:00:00.000Z';
const SECOND = '2026-12-31T10:05:00.000Z';
const values = (name: string, ticks: string[] = []) => ({ name, ticks });
const record = (updatedAt?: string | null, id = 'r1') => ({ id, updatedAt });

describe('the copy a form was made from', () => {
	const opened = () => {
		const from = new MadeFrom<ReturnType<typeof values>>();
		expect([from.expectedUpdatedAt, from.asRead]).toEqual([null, null]);
		expect(from.fillsWith(record(FIRST), values('Packer'), values(''))).toBe(true);
		expect(from.expectedUpdatedAt).toBe(FIRST);
		return from;
	};

	it('is the newest one while nothing was changed on the form', () => {
		const from = opened();
		expect(from.fillsWith(record(SECOND), values('Packer two'), values('Packer'))).toBe(true);
		expect(from.expectedUpdatedAt).toBe(SECOND);
	});

	it('stays the one the form was filled from once something was typed, so the save is refused', () => {
		const from = opened();
		expect(from.fillsWith(record(SECOND), values('Packer two'), values('My name'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(FIRST);
		// Also when it arrives again: it is the form of before that is compared.
		expect(from.fillsWith(record(SECOND), values('Packer two'), values('My name'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(FIRST);
	});

	it('moves on beside what was typed when only another part of the record changed', () => {
		const from = opened();
		expect(from.fillsWith(record(SECOND), values('Packer'), values('My name'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(SECOND);
	});

	it('moves on when the new one holds what is typed on the form', () => {
		const from = opened();
		expect(from.fillsWith(record(SECOND), values('My name'), values('My name'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(SECOND);
		expect(from.fillsWith(record(null), values('Theirs'), values('My name again'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(SECOND);
	});

	it('is the answer of the form’s own save, which fills the form as it was kept', () => {
		const from = opened();
		from.saved(record(SECOND), values('MY NAME'));
		expect(from.expectedUpdatedAt).toBe(SECOND);
		expect(from.fillsWith(record(SECOND), values('My name'), values('MY NAME'))).toBe(true);
		// Typed on before the record was read again: it stays, and the next save still goes through.
		from.saved(record(SECOND), values('MY NAME'));
		expect(from.fillsWith(record(SECOND), values('My name'), values('MY NAME, LONGER'))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(SECOND);
	});

	it('is the number of its last save for a record that counts them, the first one too', () => {
		const from = new MadeFrom<string, number>();
		expect(from.fillsWith({ id: 'r1', updatedAt: 0 }, 'Packer', '')).toBe(true);
		expect(from.expectedUpdatedAt).toBe(0);
		expect(from.fillsWith({ id: 'r1', updatedAt: 1 }, 'Packer two', 'My name')).toBe(false);
		expect(from.expectedUpdatedAt).toBe(0);
	});

	it('names the values it was filled with, for a record that says nothing of when it was saved', () => {
		const from = new MadeFrom<string>();
		expect(from.fillsWith({ id: 'care' }, '<p>Team</p>', '')).toBe(true);
		expect(from.asRead).toBe('<p>Team</p>');
		expect(from.fillsWith({ id: 'care' }, '<p>Theirs</p>', '<p>Mine</p>')).toBe(false);
		expect(from.asRead).toBe('<p>Team</p>');
		from.saved({ id: 'care' }, '<p>Kept</p>');
		expect(from.asRead).toBe('<p>Kept</p>');
	});

	it('is the answer of a button that saved one part, beside what is typed, unless somebody else saved too', () => {
		const from = opened();
		from.savedPart(record(SECOND), values('Packer', ['sent']), { ticks: ['sent'] });
		expect(from.expectedUpdatedAt).toBe(SECOND);
		expect(from.fillsWith(record(SECOND), values('Packer', ['sent']), values('My name', ['sent']))).toBe(false);
		expect(from.expectedUpdatedAt).toBe(SECOND);

		const other = opened();
		other.savedPart(record(SECOND), values('Packer two', ['sent']), { ticks: ['sent'] });
		expect(other.expectedUpdatedAt).toBe(FIRST);
		// Nothing was filled yet: there is no copy to go on from.
		const empty = new MadeFrom<ReturnType<typeof values>>();
		empty.savedPart(record(SECOND), values('Packer', ['sent']), { ticks: ['sent'] });
		expect(empty.expectedUpdatedAt).toBeNull();
	});

	it('starts again with another record, and is null for one nobody has saved', () => {
		const from = opened();
		expect(from.fillsWith(record(undefined, 'r2'), values('Other'), values('My name'))).toBe(true);
		expect(from.expectedUpdatedAt).toBeNull();
	});
});
