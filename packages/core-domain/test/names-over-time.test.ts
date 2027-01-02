import type { DetailRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { namesOverTime } from '../src/details/names-over-time';

/** The earlier names under the present one, and the next ("When a detail changes", approved 31 Dec 2026, picture 11). */
type Names = DetailRow & { legalName: string; tradeName: string | null };
const row = (id: string, from: string | null, legalName: string, over: Partial<Names> = {}): Names => ({
	id,
	from,
	recordedAt: `${from ?? '2024-04-02'}T05:00:00.000Z`,
	recordedBy: `adm_${id}`,
	kind: from ? 'day' : 'first',
	reason: null,
	legalName,
	tradeName: 'Saha Textile',
	...over,
});
const NOW = new Date('2026-12-31T10:40:00.000Z');
const list = (rows: Names[]) => namesOverTime(rows, ({ legalName, tradeName }) => [legalName, tradeName], NOW);

describe('the names over time', () => {
	it('are the next on top and each earlier one below, with who wrote down what ended or begins it', () => {
		const traders = row('traders', null, 'Saha Textile Traders');
		const limited = row('limited', '2025-08-15', 'Saha Textile Private Limited', {
			recordedAt: '2025-08-15T05:50:00.000Z',
		});
		const plain = row('plain', '2027-04-01', 'Saha Textile Limited', { recordedAt: '2026-12-31T10:40:00.000Z' });
		expect(list([traders, limited, plain])).toEqual({
			since: '2025-08-15',
			rows: [
				{
					...{ id: 'plain', names: ['Saha Textile Limited'], from: '2027-04-01', to: null, next: true },
					...{ by: 'adm_plain', at: '2026-12-31T10:40:00.000Z' },
				},
				{
					...{ id: 'traders', names: ['Saha Textile Traders'], from: null, to: '2025-08-14', next: false },
					...{ by: 'adm_limited', at: '2025-08-15T05:50:00.000Z' },
				},
			],
		});
	});

	it('has nothing to say of a record that was never changed', () => {
		expect(list([])).toEqual({ since: null, rows: [] });
		expect(list([row('only', null, 'K.R. Marketing')])).toEqual({ since: null, rows: [] });
	});

	it('leaves out a name that was typed wrong: the one put right holds from the same day', () => {
		const wrong = row('wrong', '2026-04-01', 'K.R. Marketin');
		const right = row('right', '2026-04-01', 'K.R. Marketing', {
			kind: 'slip',
			recordedAt: '2026-04-09T05:00:00.000Z',
		});
		expect(list([row('first', null, 'K.R. Traders'), right, wrong])).toMatchObject({
			since: '2026-04-01',
			rows: [{ id: 'first', names: ['K.R. Traders'], to: '2026-03-31', by: 'adm_right' }],
		});
		// Put right to the name it had before: nothing ended.
		const same = row('same', '2026-04-01', 'K.R. Traders', {
			kind: 'slip',
			recordedAt: '2026-04-09T05:00:00.000Z',
		});
		expect(list([row('first', null, 'K.R. Traders'), wrong, same])).toEqual({ since: null, rows: [] });
	});

	it('says only what changed, and since when the first name holds whatever else changed meanwhile', () => {
		const first = row('first', '2025-04-01', 'K.R. Marketing', { tradeName: null });
		const traded = row('traded', '2026-04-01', 'K.R. Marketing');
		const next = row('next', '2027-02-01', 'K.R. Marketing', { tradeName: 'Saha Textile House' });
		const last = row('last', '2027-03-01', 'K.R. Marketing', { tradeName: null });
		expect(list([row('old', null, 'K.R. Traders', { tradeName: null }), first, traded, next, last])).toMatchObject({
			since: '2025-04-01',
			rows: [
				{ id: 'last', names: ['K.R. Marketing'], from: '2027-03-01', to: null, next: true },
				{ id: 'next', names: ['Saha Textile House'], from: '2027-02-01', to: '2027-02-28', next: true },
				{ id: 'old', names: ['K.R. Traders'], to: '2025-03-31', next: false },
			],
		});
	});
});
