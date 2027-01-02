import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_UPLOADS, sweepUnusedUploads, tooOldToSave } from '../src/gift-cards/unused-uploads';

const NOW = new Date('2027-01-02T12:00:00.000Z');
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

/** A folder of uploads, each stored so many hours ago (`null`: storage doesn't say), and the ones a design names. */
function folder(uploads: Record<string, number | null>, named: string[] = []) {
	const record = vi.fn(async () => undefined);
	const gone: string[] = [];
	const storage = {
		listKeys: vi.fn(async function* (prefix: string) {
			for (const [name, hours] of Object.entries(uploads))
				yield { key: `${prefix}${name}`, bytes: 3, ...(hours === null ? {} : { storedAt: ago(hours) }) };
		}),
		delete: vi.fn(async (key: string) => void gone.push(key)),
	};
	const designs = { namesFile: vi.fn(async (key: string) => named.includes(key)) };
	return { sweep: () => sweepUnusedUploads({ storage, designs, record }, NOW), storage, designs, record, gone };
}

describe('the gift card pictures no save took', () => {
	it('go a day after they were stored, with one line that names them, and nothing else does', async () => {
		const kept = `${GIFT_CARD_UPLOADS}named`;
		const { sweep, storage, designs, record, gone } = folder(
			{ old: 24.01, young: 23.99, unknown: null, named: 400, older: 30 },
			[kept],
		);
		expect(await sweep()).toBe(2);
		expect(gone).toEqual(['gift-cards/uploads/old', 'gift-cards/uploads/older']);
		expect(storage.listKeys).toHaveBeenCalledExactlyOnceWith('gift-cards/uploads/');
		// Each is asked about right before it goes; a young one isn't touched at all.
		expect(designs.namesFile.mock.calls.flat()).toEqual([gone[0], kept, gone[1]]);
		expect(record).toHaveBeenCalledExactlyOnceWith('media.unfinished_swept', { files: gone });
	});

	it('leave no line when there is none to take', async () => {
		const { sweep, record } = folder({ young: 1 });
		expect(await sweep()).toBe(0);
		expect(record).not.toHaveBeenCalled();
	});

	it('are named as far as the sweep came when storage stops answering', async () => {
		const { sweep, storage, record } = folder({ first: 30, second: 30 });
		storage.delete.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('storage is away'));
		await expect(sweep()).rejects.toThrow('storage is away');
		expect(record).toHaveBeenCalledExactlyOnceWith('media.unfinished_swept', {
			files: ['gift-cards/uploads/first'],
		});
	});

	it('go five hundred a night', async () => {
		const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`u${i}`, 30]));
		const { sweep, gone } = folder(many);
		expect(await sweep()).toBe(500);
		expect(gone).toHaveLength(500);
	});

	it('can’t be saved any more an hour before they go, so a save under way never loses its file', () => {
		expect([22, 23, 23.01, 30].map((hours) => tooOldToSave(ago(hours), NOW))).toEqual([false, false, true, true]);
		expect(tooOldToSave(undefined, NOW)).toBe(false);
	});
});
