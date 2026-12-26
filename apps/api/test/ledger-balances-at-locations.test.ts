import { EVERY_PLACE as EVERY, type PlaceSet } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/** Balances on a day at chosen locations, never beyond the ones the person may see (reports by location, R1). */

const owner = { userId: 'adm_1', permissions: ['accounts.index'] } as never;

const at = (ids: string[]): PlaceSet => ({ every: false, ids });

function build(scope: { all: boolean; ids: string[] }) {
	const books = {
		balancesAt: vi.fn(async (_day: string, places: PlaceSet) => ({
			led_cash: places.every ? 0 : places.ids.length,
		})),
		statementLines: vi.fn(async (_id: string, _from: string, _to: string, places: PlaceSet) => [
			{ voucherId: `jv_${places.every ? 'all' : places.ids.length}`, debitPaise: 0, creditPaise: 100 },
		]),
	};
	const unused = {} as never;
	const service = new LedgerService(
		books as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		{ scope: async () => scope } as never,
		unused,
	);
	return { service, books };
}

describe('balances at chosen locations', () => {
	it('reads every location the person may see when none is chosen', async () => {
		const { service, books } = build({ all: false, ids: ['loc_bar', 'loc_shop'] });
		await service.balancesAtLocations('2026-11-30', owner, []);
		expect(books.balancesAt).toHaveBeenCalledWith('2026-11-30', at(['loc_bar', 'loc_shop']));
		const everyone = build({ all: true, ids: [] });
		await everyone.service.balancesAtLocations('2026-11-30', owner, []);
		expect(everyone.books.balancesAt).toHaveBeenCalledWith('2026-11-30', EVERY);
	});

	it('keeps only the chosen locations the person may see, and gives nothing when none is left', async () => {
		const { service, books } = build({ all: false, ids: ['loc_bar'] });
		await service.balancesAtLocations('2026-11-30', owner, ['loc_bar', 'loc_tr']);
		expect(books.balancesAt).toHaveBeenCalledWith('2026-11-30', at(['loc_bar']));
		expect(await service.balancesAtLocations('2026-11-30', owner, ['loc_tr'])).toEqual({});
		expect(books.balancesAt).toHaveBeenCalledTimes(1);
		const everyone = build({ all: true, ids: [] });
		await everyone.service.balancesAtLocations('2026-11-30', owner, ['loc_tr']);
		expect(everyone.books.balancesAt).toHaveBeenCalledWith('2026-11-30', at(['loc_tr']));
	});
});

describe('a ledger’s entries at chosen locations (revision 6, C3)', () => {
	it('reads the locations the person may see, only the chosen ones among them, and none when none is left', async () => {
		const { service, books } = build({ all: false, ids: ['loc_bar', 'loc_shop'] });
		await service.entries('cap', '2026-04-01', '2027-03-31', owner, []);
		expect(books.statementLines).toHaveBeenLastCalledWith(
			'cap',
			'2026-04-01',
			'2027-03-31',
			at(['loc_bar', 'loc_shop']),
		);
		await service.entries('cap', '2026-04-01', '2027-03-31', owner, ['loc_bar', 'loc_tr']);
		expect(books.statementLines).toHaveBeenLastCalledWith('cap', '2026-04-01', '2027-03-31', at(['loc_bar']));
		expect(await service.entries('cap', '2026-04-01', '2027-03-31', owner, ['loc_tr'])).toEqual([]);
		expect(books.statementLines).toHaveBeenCalledTimes(2);
		const everyone = build({ all: true, ids: [] });
		await everyone.service.entries('cap', '2026-04-01', '2027-03-31', owner, []);
		expect(everyone.books.statementLines).toHaveBeenLastCalledWith('cap', '2026-04-01', '2027-03-31', EVERY);
		await everyone.service.entries('cap', '2026-04-01', '2027-03-31', owner, ['loc_tr']);
		expect(everyone.books.statementLines).toHaveBeenLastCalledWith(
			'cap',
			'2026-04-01',
			'2027-03-31',
			at(['loc_tr']),
		);
	});
});
