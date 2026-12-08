import { describe, expect, it, vi } from 'vitest';

import { OpeningGstCredit } from '../src/gst/opening-gst-credit';

/** Audit V-01: the first GSTR-3B the books work out uses the input-tax credit brought into them. */
const chart = {
	ledgers: [
		{ id: 'led_cgst', systemKey: 'input_cgst' },
		{ id: 'led_sgst', systemKey: 'input_sgst' },
		{ id: 'led_igst', systemKey: 'input_igst' },
	],
};
const WB = { id: 'reg_wb', stateCode: '19' };
const TR = { id: 'reg_tr', stateCode: '16' };

function build(options: { booksStartOn?: string | null; registrations?: object[]; stores?: object[] } = {}) {
	const balancesAt = vi.fn(async () => ({ led_cgst: 1_200_000, led_sgst: 1_200_000, led_igst: 0 }));
	const service = new OpeningGstCredit(
		{
			getProfile: async () =>
				options.booksStartOn === undefined
					? { booksStartOn: '2025-04-01' }
					: { booksStartOn: options.booksStartOn },
			listRegistrations: async () => options.registrations ?? [WB],
		} as never,
		{ chart: async () => chart, balancesAt } as never,
		{ list: async () => options.stores ?? [] } as never,
	);
	return { service, balancesAt };
}

describe('OpeningGstCredit', () => {
	it('gives the credit on the books’ opening day to the books’ first month, for the only GSTIN', async () => {
		const { service, balancesAt } = build();
		expect(await service.forMonth('reg_wb', '2025-04')).toEqual({ igst: 0, cgst: 1_200_000, sgst: 1_200_000 });
		expect(balancesAt).toHaveBeenCalledWith('2025-03-31', []);
	});

	it('assumes nothing for a later month, books with no start day, no profile or an unknown GSTIN', async () => {
		expect(await build().service.forMonth('reg_wb', '2025-05')).toBeUndefined();
		expect(await build({ booksStartOn: null }).service.forMonth('reg_wb', '2025-04')).toBeUndefined();
		expect(await build().service.forMonth('reg_gone', '2025-04')).toBeUndefined();
		const noProfile = new OpeningGstCredit(
			{ getProfile: async () => null, listRegistrations: async () => [WB] } as never,
			{} as never,
			{} as never,
		);
		expect(await noProfile.forMonth('reg_wb', '2025-04')).toBeUndefined();
	});

	it('with several GSTINs, counts only the opening lines of the stores in that GSTIN’s State', async () => {
		const { service, balancesAt } = build({
			registrations: [WB, TR],
			stores: [
				{ id: 'loc_bar', stateCode: '19' },
				{ id: 'loc_aga', stateCode: '16' },
			],
		});
		await service.forMonth('reg_tr', '2025-04');
		expect(balancesAt).toHaveBeenCalledWith('2025-03-31', ['loc_aga']);
		const none = build({ registrations: [WB, TR], stores: [{ id: 'loc_bar', stateCode: '19' }] });
		expect(await none.service.forMonth('reg_tr', '2025-04')).toBeUndefined();
		expect(none.balancesAt).not.toHaveBeenCalled();
	});
});
