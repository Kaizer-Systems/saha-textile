import { describe, expect, it, vi } from 'vitest';

import {
	type AttributeChange,
	type AttributeFollowDeps,
	followAttributeChanges,
	followAttributePart,
} from '../src/index';

const TX = { step: 'one' };

/** A shop whose products p1, p2, … offer `colour`, with these changes waiting for it. */
function shop(products: number, ...changes: AttributeChange[]) {
	const ids = Array.from({ length: products }, (_, at) => `p${at + 1}`);
	const rows = changes.map((change) => ({ ...change }));
	const deps = {
		changes: {
			waiting: vi.fn(async () => ['colour']),
			next: vi.fn(async (code: string) =>
				code === 'colour' && rows[0]
					? { ...rows[0], corrections: rows.flatMap((row) => row.corrections) }
					: null,
			),
			moveOn: vi.fn(async (_id: string, after: string) => {
				rows[0]!.after = after;
			}),
			end: vi.fn(async () => {
				rows.shift();
			}),
		},
		attributes: {
			findByCode: vi.fn(async (code: string): Promise<unknown> => ({ code, label: { en: 'Colour' }, terms: [] })),
		},
		products: {
			followAttribute: vi.fn(
				async (_attribute: unknown, _corrections: unknown, part: { after: string; limit: number }) =>
					ids.slice(ids.indexOf(part.after) + 1).slice(0, part.limit),
			),
		},
		transactions: { withTransaction: vi.fn((work: (context: unknown) => Promise<unknown>) => work(TX)) },
		askForSearch: vi.fn(async (_ids: readonly string[]) => undefined),
		now: vi.fn(() => new Date('2027-01-02T04:30:00.000Z')),
	};
	return { deps, rows, as: deps as unknown as AttributeFollowDeps & { now(): Date } };
}
const change = (id: string, after = ''): AttributeChange => ({
	id,
	corrections: [{ termCode: 'red', was: { hex: id }, becomes: { hex: `${id}-now` } }],
	after,
});

describe('the products of a changed attribute', () => {
	it('follow it part by part: what they copy, their search and how far it has come, in one step each', async () => {
		const { deps, rows, as } = shop(5, change('c1'));
		expect(await followAttributePart(as, 'colour', 2)).toEqual(['p1', 'p2']);
		expect(deps.products.followAttribute).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ code: 'colour' }),
			change('c1').corrections,
			{ after: '', limit: 2 },
			TX,
		);
		expect(deps.askForSearch).toHaveBeenCalledExactlyOnceWith(['p1', 'p2']);
		expect(deps.changes.moveOn).toHaveBeenCalledExactlyOnceWith('c1', 'p2', TX);
		expect(await followAttributePart(as, 'colour', 2)).toEqual(['p3', 'p4']);
		expect(deps.changes.end).not.toHaveBeenCalled();
		expect(await followAttributePart(as, 'colour', 2)).toEqual(['p5']);
		expect(deps.changes.end).toHaveBeenCalledExactlyOnceWith('c1', TX);
		expect(rows).toEqual([]);
		expect(await followAttributePart(as, 'colour', 2)).toBeNull();
		expect(deps.transactions.withTransaction).toHaveBeenCalledTimes(4);
	});

	it('go to the last of two changes at once, and the second change takes those the first had passed already', async () => {
		const { deps, as } = shop(3, change('c1', 'p2'), change('c2'));
		expect(await followAttributeChanges(as, 2)).toEqual({ products: 4, failed: [] });
		const both = [...change('c1').corrections, ...change('c2').corrections];
		expect(
			deps.products.followAttribute.mock.calls.map(([, corrections, part]) => [corrections, part.after]),
		).toEqual([
			[both, 'p2'],
			[change('c2').corrections, ''],
			[change('c2').corrections, 'p2'],
		]);
	});

	it('are none once the attribute is gone: its change ends, and nobody is written', async () => {
		const { deps, rows, as } = shop(3, change('c1'));
		deps.attributes.findByCode.mockResolvedValue(null);
		expect(await followAttributeChanges(as)).toEqual({ products: 0, failed: [] });
		expect(deps.products.followAttribute).not.toHaveBeenCalled();
		expect(rows).toEqual([]);
	});

	it('wait for the next pass when this one has run for long', async () => {
		const { deps, rows, as } = shop(6, change('c1'));
		let second = 0;
		deps.now.mockImplementation(() => new Date(Date.UTC(2027, 0, 2) + 1_000 * (second += 9)));
		expect(await followAttributeChanges(as, 2)).toEqual({ products: 4, failed: [] });
		expect(rows).toEqual([{ ...change('c1'), after: 'p4' }]);
		expect(await followAttributeChanges(as, 2)).toEqual({ products: 2, failed: [] });
		expect(rows).toEqual([]);
	});

	it('keep their place when they cannot be written, and hold no other attribute back', async () => {
		const { deps, rows, as } = shop(3, change('c1'));
		deps.changes.waiting.mockResolvedValue(['size', 'colour']);
		deps.changes.next.mockImplementationOnce(async () => {
			throw new Error('size is not readable');
		});
		expect(await followAttributeChanges(as)).toEqual({
			products: 3,
			failed: [{ code: 'size', error: 'Error: size is not readable' }],
		});
		expect(rows).toEqual([]);
	});
});
