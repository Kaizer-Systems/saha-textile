import type { GstOpeningWrite, GstRegistration } from '@saha-textile/contracts';
import { EVERY_PLACE, StaleVersionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstOpeningService } from '../src/gst/gst-opening.service';
import { OpeningGstCredit } from '../src/gst/opening-gst-credit';

import { dayChecks, dayRefusal } from './day-checks';
import { plainSteps } from './plain-steps';

/** Audit V-01: the first GSTR-3B the books work out uses the input-tax credit brought into them. */
const chart = {
	ledgers: [
		{ id: 'led_cgst', systemKey: 'input_cgst' },
		{ id: 'led_sgst', systemKey: 'input_sgst' },
		{ id: 'led_igst', systemKey: 'input_igst' },
	],
};
const WB = { id: 'reg_wb', stateCode: '19' };
const EVE = { igst: 0, cgst: 1_200_000, sgst: 1_200_000 };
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
		expect(await service.forMonth('reg_wb', '2025-04')).toEqual({
			credit: EVE,
			on: '2025-03-31',
		});
		expect(balancesAt).toHaveBeenCalledWith('2025-03-31', EVERY_PLACE);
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
		expect(balancesAt).toHaveBeenCalledWith('2025-03-31', { every: false, ids: ['loc_aga'] });
		const none = build({ registrations: [WB, TR], stores: [{ id: 'loc_bar', stateCode: '19' }] });
		expect(await none.service.forMonth('reg_tr', '2025-04')).toBeUndefined();
		expect(none.balancesAt).not.toHaveBeenCalled();
	});
});

const NIL = { igst: 0, cgst: 0, sgst: 0 };
const portal = { igst: 0, cgst: 700_000, sgst: 650_000 };
const toReclaim = { igst: 0, cgst: 45_000, sgst: 45_000 };
const record = {
	basis: 'last_return' as const,
	lastPeriod: '2025-03',
	credit: portal,
	toReclaim,
	by: 'adm_acc',
	byName: 'Asha',
	at: '2025-04-21T06:00:00.000Z',
};

describe('what a GSTIN’s first GSTR-3B starts from (V-01)', () => {
	it('is the portal’s credit after the last return filed elsewhere, never the eve’s, once recorded', async () => {
		const { service, balancesAt } = build({ registrations: [{ ...WB, openingCredit: record }] });
		expect(await service.forFirst('reg_wb', ['2025-04'])).toEqual({ carriedIn: portal, toReclaim, opening: null });
		expect(balancesAt).not.toHaveBeenCalled();
		// The books started in April and April's return was filed elsewhere too: May's is the first here.
		const later = build({ registrations: [{ ...WB, openingCredit: { ...record, lastPeriod: '2025-04' } }] });
		expect((await later.service.forFirst('reg_wb', ['2025-05'])).carriedIn).toEqual(portal);
		expect(await later.service.forFirst('reg_wb', ['2025-04'])).toEqual({
			carriedIn: undefined,
			toReclaim: undefined,
			opening: 'filed_elsewhere',
		});
	});

	it('is nil when no return was filed before', async () => {
		const none = { ...record, basis: 'none' as const, lastPeriod: null, credit: NIL, toReclaim: NIL };
		const { service } = build({ registrations: [{ ...WB, openingCredit: none }] });
		expect(await service.forFirst('reg_wb', ['2025-04'])).toEqual({
			carriedIn: NIL,
			toReclaim: NIL,
			opening: null,
		});
	});

	it('is asked for while nothing is recorded: the eve’s balances meanwhile, in the books’ first month or its quarter', async () => {
		const asked = { toReclaim: undefined, opening: 'unanswered' };
		expect(await build().service.forFirst('reg_wb', ['2025-04'])).toEqual({ carriedIn: EVE, ...asked });
		expect(await build().service.forFirst('reg_wb', ['2025-04', '2025-05', '2025-06'])).toEqual({
			carriedIn: EVE,
			...asked,
		});
		expect(await build().service.forFirst('reg_wb', ['2025-07'])).toEqual({ carriedIn: undefined, ...asked });
	});
});

describe('recording it', () => {
	const write: GstOpeningWrite = {
		gstRegistrationId: 'reg_wb',
		month: '2025-04',
		basis: 'last_return',
		lastPeriod: '2025-03',
		credit: portal,
		toReclaim,
		expectedUpdatedAt: null,
	};
	function opening(
		drafts: { month: string; status: string; setOff?: object }[] = [],
		over: Partial<GstRegistration> = {},
		options: { person?: () => Promise<unknown>; saveFails?: Error; books?: object | null; unknown?: boolean } = {},
	) {
		let kept = {
			...WB,
			terms: [{ from: '2025-04-01', kind: 'regular', scheme: 'monthly' }],
			updatedAt: '2025-04-01T00:00:00.000Z',
			...over,
		} as unknown as GstRegistration;
		const append = vi.fn(async () => undefined);
		const service = new GstOpeningService(
			{
				getRegistration: async () => (options.unknown ? null : kept),
				// As the database keeps it: only over the copy the writer read.
				saveRegistration: async (next: GstRegistration, expected: string | null) => {
					if (options.saveFails) throw options.saveFails;
					if (kept.updatedAt !== expected)
						throw new StaleVersionError('gst_registration', kept.id, {
							version: 0,
							updatedAt: kept.updatedAt,
							updatedBy: null,
						});
					kept = next;
				},
			} as never,
			{
				listForRegistration: async () => drafts.map((d) => ({ setOff: null, ...d, returnType: 'GSTR-3B' })),
			} as never,
			{
				forMonth: async (_id: string, month: string) =>
					options.books === null || month !== '2025-04' ? undefined : { credit: EVE, on: '2025-03-31' },
			} as never,
			{ findById: options.person ?? (async () => ({ displayName: 'Asha' })) } as never,
			{ append } as never,
			{ list: async () => [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2025-04' }] } as never,
			plainSteps,
			dayChecks(),
		);
		return { service, append, kept: () => kept };
	}
	const by = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;

	it('keeps what was typed with who and when, shows it beside the books, and logs it', async () => {
		const { service, append, kept } = opening();
		expect(await service.view({ gstRegistrationId: 'reg_wb', month: '2025-04' })).toEqual({
			first: true,
			books: EVE,
			booksOn: '2025-03-31',
			record: null,
			used: false,
		});
		const view = await service.record(write, by, new Date(record.at));
		expect(view.record).toEqual(record);
		expect(kept().openingCredit).toEqual(record);
		expect(append).toHaveBeenCalledOnce();
	});

	it('names who recorded it by what is known of them, and nobody without a session', async () => {
		const named = async (person: () => Promise<unknown>, who: unknown = by) =>
			(await opening([], {}, { person }).service.record(write, who as never, new Date(record.at))).record;
		expect((await named(async () => ({ displayName: '', email: 'asha@example.com' })))?.byName).toBe(
			'asha@example.com',
		);
		expect((await named(async () => ({ username: 'asha' })))?.byName).toBe('asha');
		expect((await named(async () => null))?.byName).toBe('adm_acc');
		// The person's own record can't be read: the figures are kept all the same.
		expect((await named(() => Promise.reject(new Error('away'))))?.byName).toBe('adm_acc');
		expect(await named(async () => null, null)).toMatchObject({ by: null, byName: '' });
	});

	it('shows a quarter’s books in the month they start, nothing beside a later month, and refuses a GSTIN it doesn’t know', async () => {
		const quarterly = { terms: [{ from: '2025-04-01', kind: 'regular', scheme: 'qrmp' }] } as never;
		expect(
			await opening([], quarterly).service.view({ gstRegistrationId: 'reg_wb', month: '2025-06' }),
		).toMatchObject({ books: EVE, booksOn: '2025-03-31' });
		expect(
			await opening([], {}, { books: null }).service.view({ gstRegistrationId: 'reg_wb', month: '2025-04' }),
		).toMatchObject({ books: null, booksOn: null });
		await expect(
			opening([], {}, { unknown: true }).service.view({ gstRegistrationId: 'reg_gone', month: '2025-04' }),
		).rejects.toMatchObject({ response: { message: 'gst_registration_unknown' } });
	});

	it('is changed only from the record as it stands, and the one of before is refused', async () => {
		const { service, append, kept } = opening();
		await service.record(write, by, new Date(record.at));
		// A pop-up opened before that record was made.
		await expect(service.record({ ...write, credit: EVE }, by)).rejects.toMatchObject({
			status: 409,
			response: { message: 'gst_opening_changed' },
		});
		expect([kept().openingCredit, append.mock.calls.length]).toEqual([record, 1]);
		await service.record({ ...write, credit: EVE, expectedUpdatedAt: record.at }, by);
		expect([kept().openingCredit?.credit, append.mock.calls.length]).toEqual([EVE, 2]);
	});

	it('passes any other failure to save on', async () => {
		const down = new Error('the database is away');
		await expect(opening([], {}, { saveFails: down }).service.record(write, by)).rejects.toBe(down);
	});

	it('names a last return of before the first one filed here, or none at all', async () => {
		const at = new Date(record.at);
		const told = opening();
		for (const lastPeriod of ['2025-04', '2025-09'])
			await expect(told.service.record({ ...write, lastPeriod }, by, at)).rejects.toMatchObject(
				dayRefusal('date_after_event'),
			);
		expect(told.kept().openingCredit).toBeUndefined();
		const none = { ...write, basis: 'none' as const, lastPeriod: null, credit: NIL, toReclaim: NIL };
		expect((await opening().service.record(none, by, at)).record).toMatchObject({
			basis: 'none',
			lastPeriod: null,
		});
	});

	it('two people recording at the same moment leave one record; once a 3B is approved it can’t change', async () => {
		const { service, append, kept } = opening();
		const done = await Promise.allSettled([
			service.record(write, by, new Date('2025-04-21T06:00:00.000Z')),
			service.record({ ...write, credit: EVE }, by, new Date('2025-04-21T06:00:01.000Z')),
		]);
		expect(done.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(append).toHaveBeenCalledOnce();
		expect(kept().openingCredit?.credit).toEqual(portal);
		// One marked filed keeps what it carried whatever its own step says, so the next starts from that.
		expect(
			await opening([{ month: '2025-04', status: 'checked', setOff: {} }]).service.view({
				gstRegistrationId: 'reg_wb',
				month: '2025-05',
			}),
		).toMatchObject({ first: false, used: true });
		const used = opening([{ month: '2025-04', status: 'approved' }]);
		await expect(used.service.record(write, by)).rejects.toMatchObject({
			response: { message: 'gst_opening_used' },
		});
		expect(await used.service.view({ gstRegistrationId: 'reg_wb', month: '2025-05' })).toMatchObject({
			first: false,
			used: true,
		});
	});
});
