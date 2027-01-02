import { ConflictException } from '@nestjs/common';
import {
	type AuditLog,
	CompanyProfile,
	CompanyProfileWrite,
	type FeatureSwitches,
	type GstRegistration,
	type JournalVoucher,
} from '@saha-textile/contracts';
import { LAW_YEARS, LIMITS_V3, StaleVersionError, type CompanyRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BooksStartReader } from '../src/company/books-start';
import { CompanyController } from '../src/company/company.controller';
import { CompanyService } from '../src/company/company.service';
import { accountsRefusal } from '../src/ledger/accounts-refusal';
import type { OpeningStockDays } from '../src/purchasing/opening-stock-days';
import { dayChecks, dayRefusal } from './day-checks';

/**
 * DT-03 books start (never empty; a proposed day set at once and confirmed once; never after the earliest posted
 * document; earlier only for the super admin) and MC-01's yearly turnover record (owner-approved 12 Dec 2026).
 */

class MemoryCompany implements CompanyRepository {
	profile: CompanyProfile | null = null;
	raceWith: CompanyProfile | null = null;
	async getProfile() {
		return this.profile;
	}
	async saveProfile(p: CompanyProfile, expected: string | null) {
		if (this.raceWith) {
			this.profile = this.raceWith;
			this.raceWith = null;
			throw new StaleVersionError('company_profile', 'company', { version: 0, updatedAt: '', updatedBy: null });
		}
		if ((this.profile?.updatedAt ?? null) !== expected) throw new Error('stale');
		this.profile = p;
	}
	async listRegistrations(): Promise<GstRegistration[]> {
		return [];
	}
	async getRegistration() {
		return null;
	}
	async findRegistrationByGstin() {
		return null;
	}
	async saveRegistration() {}
	async getFeatures(): Promise<FeatureSwitches | null> {
		return null;
	}
	async saveFeatures() {}
}

/** A posted voucher as the books-start rules read it: its kind, its day and, for some, what posted it. */
type Posted = Pick<JournalVoucher, 'date' | 'kind'> & { from?: string };
/** The days the vouchers stand on, by kind and source, as the ledger answers them. */
const ledger = (vouchers: Posted[]) => ({
	postedDays: async () =>
		vouchers.map((v) => ({ kind: v.kind, sourceType: v.from ?? null, first: v.date, last: v.date })),
});
const roles = { findByKey: async (key: string) => (key === 'administrator' ? { id: 'role_admin' } : null) } as never;
const assignments = {
	findActive: async (userId: string) => (userId === 'usr_super' ? { id: 'asg' } : null),
} as never;
const templates = (years = LAW_YEARS.entries, limits: typeof LIMITS_V3.entries = []) =>
	({
		booksSetUp: async () => false,
		ruleSetEntries: async (code: string) => (code === 'RS-YEARS' ? years : code === 'RS-LIMITS' ? limits : []),
	}) as never;
const setup = (
	vouchers: Posted[] = [],
	saved: Partial<CompanyProfile> | null = {},
	openingStock: Pick<OpeningStockDays, 'refuseMove' | 'moveWith'> | null = null,
	names: Record<string, string> = {},
	limits: typeof LIMITS_V3.entries = [],
) => {
	const repo = new MemoryCompany();
	repo.profile =
		saved === null
			? null
			: CompanyProfile.parse({
					kind: 'proprietorship',
					proprietor: { name: 'K R', pan: 'AAAPK1234K' },
					updatedAt: '2026-12-01T00:00:00.000Z',
					...saved,
				});
	const rows: AuditLog[] = [];
	const audit = { append: async (row: AuditLog) => (rows.push(row), row) };
	const service = new CompanyService(
		repo,
		{ get: async () => null, save: async () => undefined, nameHome: async () => undefined },
		templates(LAW_YEARS.entries, limits),
		audit,
		ledger(vouchers),
		roles,
		assignments,
		null,
		{ isAdministrator: async (userId: string | null | undefined) => userId === 'usr_super' },
		dayChecks(),
		null,
		openingStock,
		null,
		null,
		{ findById: async (id: string) => (names[id] ? { displayName: names[id] } : null) } as never,
	);
	return { repo, rows, service };
};

describe('how an asset’s first month of use is charged, from a day on (V-14)', () => {
	const NOW = new Date('2026-12-05T06:00:00.000Z');
	/** A choice as the page sends it: over the company profile it was opened on. */
	const from = (
		day: string,
		{ profile }: Pick<MemoryCompany, 'profile'>,
		basis: 'by_days' | 'full_month' = 'by_days',
	) => ({ from: day, basis, expectedUpdatedAt: profile?.updatedAt ?? null });

	it('is chosen for today or a later day, once per day, and the change is logged', async () => {
		const { service, repo, rows } = setup();
		await expect(service.saveAssetFirstMonth(from('2026-12-04', repo), 'usr_acc', true, NOW)).rejects.toMatchObject(
			dayRefusal('asset_first_month_past'),
		);
		expect(repo.profile?.assetFirstMonth ?? []).toEqual([]);
		await service.saveAssetFirstMonth(from('2027-04-01', repo, 'full_month'), 'usr_acc', true, NOW);
		await service.saveAssetFirstMonth(from('2026-12-05', repo, 'full_month'), 'usr_acc', true, NOW);
		const kept = await service.saveAssetFirstMonth(from('2026-12-05', repo), 'usr_acc', true, NOW);
		expect(kept.map(({ from: day, basis, by }) => [day, basis, by])).toEqual([
			['2026-12-05', 'by_days', 'usr_acc'],
			['2027-04-01', 'full_month', 'usr_acc'],
		]);
		expect(repo.profile?.assetFirstMonth).toEqual(kept);
		expect(rows.map(({ action }) => action)).toEqual(Array(3).fill('company.asset_first_month'));
	});

	it('needs the right to change the company, and a company saved once', async () => {
		const { service, repo } = setup();
		await expect(service.saveAssetFirstMonth(from('2026-12-05', repo), 'usr_acc', false, NOW)).rejects.toThrow(
			'company_edit_needed',
		);
		await expect(
			setup([], null).service.saveAssetFirstMonth(from('2026-12-05', { profile: null }), 'usr_acc', true, NOW),
		).rejects.toThrow('company_profile_needed');
	});
});

describe('the books start, as the date rules read it', () => {
	it('is the same answer Settings › Company gives, whether the day is set or worked out from the books', async () => {
		const posted: Posted[] = [
			{ date: '2025-03-31', kind: 'opening' },
			{ date: '2025-04-03', kind: 'document' },
		];
		for (const saved of [{}, { booksStartOn: '2025-04-02' }]) {
			const { service, repo } = setup(posted, saved);
			expect(await new BooksStartReader(repo, ledger(posted)).booksStart()).toEqual(await service.booksStart());
		}
	});
});

describe('the books start day (DT-03)', () => {
	it('proposes the day after the opening balances, and sets it at once for a posting, logged', async () => {
		const { service, repo, rows } = setup([
			{ date: '2025-03-31', kind: 'opening' },
			{ date: '2025-04-03', kind: 'document' },
			{ date: '2025-05-10', kind: 'payment' },
		]);
		expect(await service.booksStart()).toEqual({
			booksStartOn: null,
			confirmedAt: null,
			proposed: '2025-04-01',
			basis: 'opening_balances',
			earliestEntryOn: '2025-04-03',
			openingBalancesOn: '2025-03-31',
		});
		expect(await service.booksStartFor('2025-06-01')).toBe('2025-04-01');
		expect(repo.profile?.booksStartOn).toBe('2025-04-01');
		expect(repo.profile?.booksStartConfirmedAt).toBeUndefined();
		expect(rows.map((r) => [r.action, r.actorUserId])).toEqual([['company.books_start.set', null]]);
		// Once set, it is read straight from the profile.
		expect(await service.booksStartFor('2027-01-01')).toBe('2025-04-01');
		expect((await service.booksStart()).basis).toBe('set');
	});

	it('reads balances brought in from another program as the opening, and lets their day be confirmed', async () => {
		const { service, repo, rows } = setup([
			{ date: '2025-03-31', kind: 'journal', from: 'import' },
			{ date: '2025-04-03', kind: 'document', from: 'taxInvoice' },
			// A bank account added later, with what it held that evening: not the day the books start.
			{ date: '2025-08-31', kind: 'opening', from: 'bankAccount' },
		]);
		expect(await service.booksStart()).toMatchObject({
			proposed: '2025-04-01',
			basis: 'opening_balances',
			earliestEntryOn: '2025-04-03',
			openingBalancesOn: '2025-03-31',
		});
		// The import names the day itself; another day than the one then set is refused, and the day can be confirmed.
		await service.startBooksFor('2025-04-01', 'usr_m');
		expect(repo.profile).toMatchObject({ booksStartOn: '2025-04-01' });
		expect(repo.profile?.booksStartConfirmedAt).toBeUndefined();
		await expect(service.startBooksFor('2025-05-01', 'usr_m')).rejects.toMatchObject({
			response: { message: 'import_start_differs' },
		});
		// A second import from the same day finds it set, and writes nothing.
		const written = rows.length;
		await service.startBooksFor('2025-04-01', 'usr_m');
		expect(rows).toHaveLength(written);
		const state = await service.confirmBooksStart('2025-04-01', 'usr_m', true, repo.profile?.updatedAt ?? null);
		expect(state.booksStartOn).toBe('2025-04-01');
		expect(state.confirmedAt).not.toBeNull();
	});

	it('refuses an import from a day the books don’t allow, naming their first day, or when another is set meanwhile', async () => {
		const refused = (first: string) => ({
			status: 409,
			response: {
				message: 'books_start_after_first_entry',
				issues: [{ params: { typed: '2025-05-01', first } }],
			},
		});
		// An entry stands on 3 April; or only the opening balances of 31 March, so the books start on 1 April.
		const entered = setup([{ date: '2025-04-03', kind: 'document' }]);
		await expect(entered.service.startBooksFor('2025-05-01', 'usr_m')).rejects.toMatchObject(refused('2025-04-03'));
		const opened = setup([{ date: '2025-03-31', kind: 'opening' }]);
		await expect(opened.service.startBooksFor('2025-05-01', 'usr_m')).rejects.toMatchObject(refused('2025-03-31'));
		expect([entered.repo.profile?.booksStartOn, opened.repo.profile?.booksStartOn]).toEqual([null, null]);
		// Another person's day saved while this one was: theirs stands, and this import is told so.
		const raced = setup();
		raced.repo.raceWith = { ...(raced.repo.profile as CompanyProfile), booksStartOn: '2025-04-01' };
		await expect(raced.service.startBooksFor('2025-05-01', 'usr_m')).rejects.toMatchObject({
			response: {
				message: 'import_start_differs',
				issues: [{ params: { startsOn: '2025-04-01', typed: '2025-05-01' } }],
			},
		});
	});

	it('else the first day of the earliest entry’s month; on empty books the posting’s month, kept from then on', async () => {
		expect(await setup([{ date: '2025-07-19', kind: 'journal' }]).service.booksStartFor('2026-01-05')).toBe(
			'2025-07-01',
		);
		const empty = setup();
		expect(await empty.service.booksStartFor('2026-01-05')).toBe('2026-01-01');
		expect(empty.repo.profile?.booksStartOn).toBe('2026-01-01');
		// Before Settings › Company is first saved the day is worked out, not stored.
		const fresh = setup([], null);
		expect(await fresh.service.booksStartFor('2026-01-05')).toBe('2026-01-01');
		expect(fresh.repo.profile).toBeNull();
		expect(await fresh.service.booksStart()).toMatchObject({ booksStartOn: null, proposed: null, basis: 'none' });
	});

	it('takes another instance’s day when it set one first, and says so when the profile changed otherwise', async () => {
		const raced = setup([{ date: '2025-07-19', kind: 'journal' }]);
		raced.repo.raceWith = { ...(raced.repo.profile as CompanyProfile), booksStartOn: '2025-04-01' };
		expect(await raced.service.booksStartFor('2026-01-05')).toBe('2025-04-01');
		const changed = setup([{ date: '2025-07-19', kind: 'journal' }]);
		changed.repo.raceWith = { ...(changed.repo.profile as CompanyProfile), legalName: 'Other' };
		await expect(changed.service.booksStartFor('2026-01-05')).rejects.toMatchObject({
			response: { message: 'company_profile_changed' },
		});
	});

	it('sets the proposed day at start-up once (the release step), and logs a failure without stopping the start', async () => {
		const { service, repo } = setup([{ date: '2025-08-02', kind: 'receipt' }]);
		await service.settleBooksStartAtStart();
		expect(repo.profile?.booksStartOn).toBe('2025-08-01');
		expect(await service.settleBooksStart()).toBe('2025-08-01');
		expect(await setup().service.settleBooksStart()).toBeNull();
		expect(await setup([], null).service.settleBooksStart()).toBeNull();
		const broken = setup();
		vi.spyOn(broken.repo, 'getProfile').mockRejectedValueOnce(new Error('down'));
		const logged = vi.spyOn(
			(broken.service as unknown as { logger: { error: (m: string) => void } }).logger,
			'error',
		);
		logged.mockImplementation(() => undefined);
		await broken.service.settleBooksStartAtStart();
		expect(logged).toHaveBeenCalledWith('books start not settled: down');
	});

	it('is confirmed by a person; never after the earliest posted document; earlier only by the super admin', async () => {
		const { service, repo, rows } = setup([{ date: '2025-04-10', kind: 'document' }], {
			booksStartOn: '2025-04-01',
		});
		const updatedAt = () => repo.profile?.updatedAt ?? null;
		await expect(service.confirmBooksStart('2025-04-01', 'usr_m', false, updatedAt())).rejects.toThrow(
			'company_edit_needed',
		);
		await expect(service.confirmBooksStart('2025-04-11', 'usr_m', true, updatedAt())).rejects.toMatchObject({
			response: { message: 'books_start_after_first_entry' },
		});
		await expect(service.confirmBooksStart('2024-04-01', 'usr_m', true, updatedAt())).rejects.toMatchObject({
			response: { message: 'books_start_earlier_super_admin' },
		});
		// The day that stops it is named: the opening balances' with no entry yet; on empty books there is none.
		const stopped = async (vouchers: Posted[], day: string) => {
			const books = setup(vouchers, { booksStartOn: '2025-04-01' });
			const at = books.repo.profile?.updatedAt ?? null;
			const error = await books.service.confirmBooksStart(day, 'usr_m', true, at).catch((e: unknown) => e);
			const { message, issues } = (error as { response: { message: string; issues: { params?: object }[] } })
				.response;
			return [message, issues[0]?.params];
		};
		expect(await stopped([{ date: '2025-03-31', kind: 'opening' }], '2025-05-01')).toEqual([
			'books_start_after_first_entry',
			{ first: '2025-03-31' },
		]);
		expect(await stopped([], '2024-04-01')).toEqual(['books_start_earlier_super_admin', undefined]);
		const state = await service.confirmBooksStart('2025-04-01', 'usr_m', true, updatedAt());
		expect(state).toMatchObject({ booksStartOn: '2025-04-01', basis: 'set' });
		expect(repo.profile?.booksStartConfirmedBy).toBe('usr_m');
		expect((await service.confirmBooksStart('2024-04-01', 'usr_super', true, updatedAt())).booksStartOn).toBe(
			'2024-04-01',
		);
		expect(rows.map((r) => r.action)).toEqual(['company.books_start.confirm', 'company.books_start.confirm']);
		await expect(
			setup([], null).service.confirmBooksStart('2025-04-01', 'usr_m', true, null),
		).rejects.toMatchObject({
			response: { message: 'company_profile_needed' },
		});
	});

	it('takes the policy for an asset’s first month from someone who may edit the company, once it is saved', async () => {
		const write = { from: '2026-12-01', basis: 'days', expectedUpdatedAt: null } as never;
		await expect(setup().service.saveAssetFirstMonth(write, 'usr_m', false)).rejects.toMatchObject({
			status: 403,
			response: { message: 'company_edit_needed' },
		});
		await expect(setup([], null).service.saveAssetFirstMonth(write, 'usr_m', true)).rejects.toMatchObject({
			status: 409,
			response: { message: 'company_profile_needed' },
		});
	});

	it('keeps, proposes or changes the day on a profile save, under the same rules', async () => {
		const { service, repo } = setup([{ date: '2025-05-02', kind: 'document' }], { booksStartOn: null });
		const write = (over: Partial<CompanyProfileWrite> = {}) =>
			CompanyProfileWrite.parse({ ...repo.profile, ...over });
		// Left out on a company with entries: the proposed day is set.
		await service.saveProfile(write({ booksStartOn: null }), 'usr_m', true, repo.profile?.updatedAt ?? null);
		expect(repo.profile).toMatchObject({ booksStartOn: '2025-05-01' });
		expect(repo.profile?.booksStartConfirmedAt).toBeUndefined();
		// Left out again: the stored day stays.
		await service.saveProfile(write({ booksStartOn: null }), 'usr_m', true, repo.profile?.updatedAt ?? null);
		expect(repo.profile?.booksStartOn).toBe('2025-05-01');
		// Changed by a person: checked and confirmed.
		await expect(
			service.saveProfile(write({ booksStartOn: '2025-06-01' }), 'usr_m', true, repo.profile?.updatedAt ?? null),
		).rejects.toMatchObject({ response: { message: 'books_start_after_first_entry' } });
		await service.saveProfile(
			write({ booksStartOn: '2025-05-02' }),
			'usr_m',
			true,
			repo.profile?.updatedAt ?? null,
		);
		expect(repo.profile).toMatchObject({ booksStartOn: '2025-05-02', booksStartConfirmedBy: 'usr_m' });
		// The same day again is no change; the yearly turnovers survive a save.
		repo.profile = CompanyProfile.parse({
			...repo.profile,
			yearTurnovers: [{ financialYear: '2024-25', businessINR: 1, confirmedAt: '2026-04-02T00:00:00.000Z' }],
		});
		await service.saveProfile(
			write({ booksStartOn: '2025-05-02' }),
			'usr_other',
			true,
			repo.profile?.updatedAt ?? null,
		);
		expect(repo.profile).toMatchObject({ booksStartConfirmedBy: 'usr_m' });
		expect(repo.profile?.yearTurnovers).toHaveLength(1);
		// Setting a company up asks for the day: with nothing posted there is none to propose.
		const empty = setup([], null);
		const first = CompanyProfileWrite.parse({
			kind: 'proprietorship',
			proprietor: { name: 'K R', pan: 'AAAPK1234K' },
		});
		await expect(empty.service.saveProfile(first, 'usr_m', true, null)).rejects.toMatchObject({
			response: { message: 'books_start_needed' },
		});
		await empty.service.saveProfile({ ...first, booksStartOn: '2026-04-01' }, 'usr_m', true, null);
		expect(empty.repo.profile).toMatchObject({ booksStartOn: '2026-04-01', booksStartConfirmedBy: 'usr_m' });
	});

	it('takes the day of the opening stock with a start that moves, and saves by itself when it doesn’t', async () => {
		const moves: unknown[] = [];
		const asked: unknown[] = [];
		const { service, repo } = setup(
			[],
			{ booksStartOn: '2026-04-01' },
			{
				refuseMove: async (current, next) => void asked.push([current, next]),
				moveWith: async (start, save) => {
					moves.push(start);
					await save({} as never);
				},
			},
		);
		const write = (over: Partial<CompanyProfileWrite>) => CompanyProfileWrite.parse({ ...repo.profile, ...over });
		const at = () => repo.profile?.updatedAt ?? null;
		await service.confirmBooksStart('2026-07-01', 'usr_super', true, at());
		await service.saveProfile(write({ booksStartOn: '2026-05-01' }), 'usr_super', true, at());
		expect(moves).toEqual([
			{ from: '2026-04-01', to: '2026-07-01' },
			{ from: '2026-07-01', to: '2026-05-01' },
		]);
		expect(asked).toEqual([
			['2026-04-01', '2026-07-01'],
			['2026-07-01', '2026-05-01'],
		]);
		expect(repo.profile).toMatchObject({ booksStartOn: '2026-05-01' });
		// The same day confirmed again, and a save about something else, move nothing.
		await service.confirmBooksStart('2026-05-01', 'usr_super', true, at());
		await service.saveProfile(write({ tradeName: 'Saha Textile' }), 'usr_super', true, at());
		expect(moves).toHaveLength(2);
		expect(repo.profile).toMatchObject({ booksStartOn: '2026-05-01', tradeName: 'Saha Textile' });
		// A first start: no load was posted before there was one.
		const fresh = setup(
			[],
			{ booksStartOn: null },
			{
				refuseMove: async () => undefined,
				moveWith: async () => void moves.push('moved'),
			},
		);
		await fresh.service.confirmBooksStart('2026-04-01', 'usr_super', true, fresh.repo.profile?.updatedAt ?? null);
		expect(fresh.repo.profile).toMatchObject({ booksStartOn: '2026-04-01' });
		expect(moves).toHaveLength(2);
	});

	it('keeps the start where goods of the opening stock came on or after the new one', async () => {
		const moveWith = vi.fn();
		const { service, repo } = setup(
			[],
			{ booksStartOn: '2026-04-01' },
			{
				refuseMove: async (_current, from) => {
					throw new ConflictException(accountsRefusal('books_start_opening_received', { count: 3, from }));
				},
				moveWith,
			},
		);
		await expect(
			service.confirmBooksStart('2025-10-01', 'usr_super', true, repo.profile?.updatedAt ?? null),
		).rejects.toMatchObject({ response: { message: 'books_start_opening_received' } });
		expect(moveWith).not.toHaveBeenCalled();
		expect(repo.profile).toMatchObject({ booksStartOn: '2026-04-01' });
	});

	it('refuses a company’s books year in another month than the law’s (RS-YEARS), not a proprietor’s', async () => {
		const company = setup([], null);
		const write = CompanyProfileWrite.parse({
			kind: 'private_limited',
			cin: 'U17100WB2020PTC123456',
			directors: [
				{ id: 'd1', name: 'A', din: '00000001', since: '2020-01-01' },
				{ id: 'd2', name: 'B', din: '00000002', since: '2020-01-01' },
			],
			financialYearStartMonth: 1,
			booksStartOn: '2026-04-01',
		});
		await expect(company.service.saveProfile(write, 'usr_m', true, null)).rejects.toMatchObject({
			response: { message: 'books_year_fixed_by_law' },
		});
		await company.service.saveProfile({ ...write, financialYearStartMonth: 4 }, 'usr_m', true, null);
		const proprietor = setup([], null);
		await proprietor.service.saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				proprietor: { name: 'K R', pan: 'AAAPK1234K' },
				financialYearStartMonth: 1,
				booksStartOn: '2026-01-01',
			}),
			'usr_m',
			true,
			null,
		);
		expect(proprietor.repo.profile?.financialYearStartMonth).toBe(1);
	});

	it('knows the super admin by the Administrator role only, and nobody without the role stores', async () => {
		const { service } = setup();
		expect(await service.isSuperAdmin('usr_super')).toBe(true);
		expect(await service.isSuperAdmin('usr_m')).toBe(false);
		expect(await service.isSuperAdmin(null)).toBe(false);
		const bare = new CompanyService(new MemoryCompany(), {} as never, templates(), {
			append: async (r: AuditLog) => r,
		});
		expect(await bare.isSuperAdmin('usr_super')).toBe(false);
		expect(await bare.booksStart()).toMatchObject({ earliestEntryOn: null, openingBalancesOn: null });
		const noRole = new CompanyService(
			new MemoryCompany(),
			{} as never,
			templates(),
			{ append: async (r: AuditLog) => r },
			null,
			{ findByKey: async () => null } as never,
			assignments,
		);
		expect(await noRole.isSuperAdmin('usr_super')).toBe(false);
	});
});

describe('last year’s turnover for the whole PAN (MC-01)', () => {
	it('is confirmed by a person, one figure a year, and read for the year before a day', async () => {
		const { service, repo, rows } = setup();
		const write = {
			financialYear: '2025-26',
			businessINR: 9_500_000,
			professionINR: 0,
			note: '',
			expectedUpdatedAt: null,
		};
		await expect(service.confirmTurnover(write, 'usr_m', false)).rejects.toThrow('company_edit_needed');
		const years = await service.confirmTurnover(
			{ ...write, expectedUpdatedAt: repo.profile?.updatedAt ?? null },
			'usr_m',
			true,
		);
		expect(years).toEqual([
			expect.objectContaining({ financialYear: '2025-26', businessINR: 9_500_000, confirmedBy: 'usr_m' }),
		]);
		expect(await service.turnoverFor('2025-26')).toMatchObject({ businessINR: 9_500_000 });
		expect(await service.turnoverFor('2024-25')).toBeNull();
		expect(await service.turnoverStatus('2026-04-01')).toMatchObject({
			financialYear: '2025-26',
			record: { businessINR: 9_500_000 },
		});
		expect((await service.turnoverStatus('2026-03-31')).record).toBeNull();
		expect(rows.map((r) => r.action)).toEqual(['company.turnover.confirm']);
		const none = setup([], null).service;
		expect(await none.turnoverFor('2025-26')).toBeNull();
		expect(await none.turnoverStatus('2026-04-01')).toEqual({
			financialYear: '2025-26',
			record: null,
			years: [],
			readIn: '2026-27',
			rows: [{ financialYear: '2025-26', record: null, confirmedByName: null }],
			earlier: ['2024-25', '2023-24', '2022-23', '2021-22', '2020-21', '2019-20', '2018-19', '2017-18'],
			eInvoice: null,
			updatedAt: null,
		});
		await expect(none.confirmTurnover(write, 'usr_m', true)).rejects.toMatchObject({
			response: { message: 'company_profile_needed' },
		});
	});
});

describe('the rows of Turnover by year (SA-02)', () => {
	const record = (financialYear: string, confirmedBy: string | null) => ({
		financialYear,
		businessINR: 1,
		professionINR: 0,
		confirmedAt: '2026-04-05T06:00:00.000Z',
		confirmedBy,
		note: '',
	});
	const shown = async (saved: Partial<CompanyProfile>, day = '2027-01-02') =>
		(await setup([], saved, null, { usr_m: 'Mita' }).service.turnoverStatus(day)).rows.map((row) => [
			row.financialYear,
			row.record?.businessINR ?? null,
			row.confirmedByName,
		]);

	it('run from the year before the books start to the year just ended, each with who confirmed it', async () => {
		expect(
			await shown({
				booksStartOn: '2024-04-01',
				yearTurnovers: [record('2025-26', 'usr_m'), record('2023-24', 'usr_gone')],
			}),
		).toEqual([
			['2025-26', 1, 'Mita'],
			['2024-25', null, null],
			['2023-24', 1, null],
		]);
	});

	it('go back to an older year somebody confirmed, and hold the year just ended for books that start later', async () => {
		expect(await shown({ booksStartOn: '2026-04-01', yearTurnovers: [record('2023-24', null)] })).toEqual([
			['2025-26', null, null],
			['2024-25', null, null],
			['2023-24', 1, null],
		]);
		expect(await shown({ booksStartOn: '2027-04-01' })).toEqual([['2025-26', null, null]]);
		expect(await shown({})).toEqual([['2025-26', null, null]]);
	});

	it('leave the years before them to be added, newest first, back to the first year of GST', async () => {
		const earlier = async (saved: Partial<CompanyProfile>) =>
			(await setup([], saved).service.turnoverStatus('2027-01-02')).earlier;
		expect(await earlier({ booksStartOn: '2021-04-01' })).toEqual(['2019-20', '2018-19', '2017-18']);
		// One added and confirmed moves the rows back to it, with the years between still to be confirmed.
		expect(await earlier({ yearTurnovers: [record('2018-19', null)] })).toEqual(['2017-18']);
		expect(await earlier({ booksStartOn: '2017-07-01' })).toEqual([]);
	});

	it('say which year’s TDS reads the last one, and the company’s last save', async () => {
		const status = await setup().service.turnoverStatus('2027-03-31');
		expect([status.readIn, status.financialYear, status.updatedAt]).toEqual([
			'2026-27',
			'2025-26',
			'2026-12-01T00:00:00.000Z',
		]);
	});
});

describe('whether e-invoices are needed, by the years confirmed (SA-02)', () => {
	const year = (financialYear: string, businessINR: number, professionINR = 0) => ({
		financialYear,
		businessINR,
		professionINR,
		confirmedAt: '2026-04-05T06:00:00.000Z',
		confirmedBy: null,
		note: '',
	});
	const asked = async (yearTurnovers: CompanyProfile['yearTurnovers'], day = '2027-01-02') =>
		(await setup([], { yearTurnovers }, null, {}, LIMITS_V3.entries).service.turnoverStatus(day)).eInvoice;
	const law = { limitINR: 5_00_00_000, since: '2017-18' };
	const ALL = Array.from({ length: 9 }, (_, at) => `${2017 + at}-${18 + at}`);

	it('can’t be said from one year under the limit: the others since GST began are named', async () => {
		expect(await asked([year('2025-26', 62_40_000)])).toEqual({
			...law,
			needed: false,
			missingYears: ALL.slice(0, -1),
		});
		expect(await asked([])).toEqual({ ...law, needed: false, missingYears: ALL });
	});

	it('is said once a year is above it, business and profession together, or every year is under it', async () => {
		expect(await asked([year('2019-20', 4_00_00_000, 1_00_00_001)])).toEqual({
			...law,
			needed: true,
			missingYears: [],
		});
		expect(await asked(ALL.map((each) => year(each, 62_40_000)))).toEqual({
			...law,
			needed: false,
			missingYears: [],
		});
	});

	it('says nothing on a day no limit was in force, or before one of GST’s years was over', async () => {
		expect(await asked([], '2020-09-30')).toBeNull();
		const early = LIMITS_V3.entries.map((entry) => ({ ...entry, from: '2017-07-01' }));
		const service = setup([], {}, null, {}, early).service;
		expect((await service.turnoverStatus('2018-03-31')).eInvoice).toBeNull();
	});
});

describe('the year a turnover is confirmed for', () => {
	const NOW = new Date('2026-12-26T06:00:00.000Z');
	const write = (financialYear: string) => ({
		financialYear,
		businessINR: 9_500_000,
		professionINR: 0,
		note: '',
		expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
	});

	it('is one that is over, one before the books start included', async () => {
		for (const year of ['2025-26', '2024-25']) {
			const { service } = setup([], { booksStartOn: '2026-04-01' });
			expect(await service.confirmTurnover(write(year), 'usr_m', true, NOW)).toHaveLength(1);
		}
	});

	it('is never the running year, one still to come, or no year at all, and nothing is saved then', async () => {
		const { service, repo, rows } = setup([], { booksStartOn: '2026-04-01' });
		for (const [year, code] of [
			['2026-27', 'date_not_ended'],
			['2031-32', 'date_not_ended'],
			['2026-05', 'date_not_a_day'],
		] as const)
			await expect(service.confirmTurnover(write(year), 'usr_m', true, NOW), year).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code, path: 'financialYear' })] },
			});
		expect(repo.profile?.yearTurnovers).toBeUndefined();
		expect(rows).toEqual([]);
	});

	it('is over from India’s 1 April on', async () => {
		const last = new Date('2027-03-31T18:29:00.000Z');
		await expect(setup().service.confirmTurnover(write('2026-27'), 'usr_m', true, last)).rejects.toMatchObject(
			dayRefusal('date_not_ended'),
		);
		const first = new Date('2027-03-31T18:30:00.000Z');
		expect(await setup().service.confirmTurnover(write('2026-27'), 'usr_m', true, first)).toHaveLength(1);
	});
});

describe('the routes (Settings › Company)', () => {
	const owner = { userId: 'usr_m', permissions: ['company.edit'] } as never;
	it('reads and confirms the books start and the turnover', async () => {
		const { service, repo } = setup([{ date: '2025-04-03', kind: 'document' }]);
		const routes = new CompanyController(service);
		expect((await routes.booksStart()).proposed).toBe('2025-04-01');
		expect(
			(
				await routes.confirmBooksStart(
					{ booksStartOn: '2025-04-01', expectedUpdatedAt: repo.profile?.updatedAt ?? null },
					owner,
				)
			).booksStartOn,
		).toBe('2025-04-01');
		const write = {
			financialYear: '2025-26',
			businessINR: 1,
			professionINR: 0,
			note: '',
			expectedUpdatedAt: repo.profile?.updatedAt ?? null,
		};
		expect(await routes.confirmTurnover(write, owner)).toHaveLength(1);
		expect((await routes.turnover({ day: '2026-05-01' })).record?.businessINR).toBe(1);
		expect((await routes.turnover({})).financialYear).toMatch(/^\d{4}-\d{2}$/);
		expect((await routes.profile()).kind).toBe('proprietorship');
		expect(await routes.registrations()).toEqual([]);
	});
});
