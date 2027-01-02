import { AsyncLocalStorage } from 'node:async_hooks';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogListQuery,
	CompanyProfileWrite,
	DetailChange,
	GstRegistrationWrite,
	type Location,
	LocationUpdate,
	LocationWrite,
} from '@saha-textile/contracts';
import { getMongoose, SequenceModel, sessionFrom } from '@saha-textile/adapters-db-mongo';
import type {
	AuditLogRepository,
	CompanyRepository,
	DetailPapersPort,
	DocumentIssuerRepository,
	LocationRepository,
	NumberAllocatorPort,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { AuditLogsService } from '../src/admin/audit-logs.service';
import { CompanyService } from '../src/company/company.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	DETAIL_PAPERS,
	DOCUMENT_ISSUER_REPOSITORY,
	LOCATION_REPOSITORY,
	NUMBER_ALLOCATOR,
	TRANSACTION_MANAGER,
} from '../src/infra/tokens';
import { CompanyWithBooksService } from '../src/ledger/company-with-books';
import { LocationsService } from '../src/locations/locations.service';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
import { bootOn, canRun, gstin, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';

/**
 * A name or an address that papers carry, saved on the whole API and the replica set ("When a detail changes", approved
 * 31 Dec 2026): the record, its row and its line in the edit log are one step, a second press or somebody else's save
 * in between changes nothing twice, and every issued paper keeps the name of its own day.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_details_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/detail-changes-replica-set.test.ts
 */
const DATABASE = 'saha_textile_details_test';
const PAN = 'AAAPS4321Q';
const OLD = 'Saha Textile (old name)';
const NEW = 'Saha Textile (new name)';
const HELD = { kind: 'taxInvoice' as const, id: 'ti_1' };

/** Taken before any step runs: a save made through it has a step of its own. */
const apart = AsyncLocalStorage.snapshot();

describe.skipIf(!canRun())('a detail that papers carry', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const company = () => service(app, CompanyService);
	const locations = () => service(app, LocationsService);
	const papers = () => app.get<DetailPapersPort>(DETAIL_PAPERS, { strict: false });
	const at = (moment: string) => vi.setSystemTime(new Date(moment));

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-12-01T06:00:00.000Z');
		app = await bootOn(DATABASE);
		await saveName(OLD, null);
	}, 120_000);
	afterEach(async () => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		await app.close();
	});
	afterAll(() => shutDown(undefined));

	const named = (legalName: string) =>
		CompanyProfileWrite.parse({
			kind: 'proprietorship',
			legalName,
			tradeName: 'Saha Textile',
			pan: PAN,
			booksStartOn: '2026-04-01',
			proprietor: { name: 'Rina Das', pan: PAN, openingCapitalINR: 0 },
		});
	const saveName = async (legalName: string, change: object | null, readAt?: string | null) =>
		company().saveProfile(
			named(legalName),
			OWNER_ID,
			true,
			readAt === undefined ? (await company().profile()).updatedAt : readAt,
			change && DetailChange.parse(change),
		);
	/** An invoice as the register of numbers and the invoices hold it. */
	let count = 0;
	const issue = async (number: string, locationId: string | null = null) => {
		const now = new Date().toISOString();
		const day = now.slice(0, 10);
		const { connection } = getMongoose();
		const held = { number, gstin: 'GSTIN-OF-THE-TEST', createdAt: now };
		await connection
			.collection('taxInvoices')
			.insertOne({ _id: number as never, ...held, date: day, locationId, status: 'issued' });
		await connection.collection('issuedNumbers').insertOne({
			_id: `reg_${number}` as never,
			...held,
			...{ series: 'taxInvoice', scope: held.gstin, year: '2026-27', count: (count += 1) },
			day,
			issuedAt: now,
			holder: { kind: 'taxInvoice', id: number },
		});
	};
	const steps = () => app.get<TransactionManagerPort>(TRANSACTION_MANAGER, { strict: false });
	/** The next invoice, whose number the one allocator gives in the step that saves it, as every issuing step does. */
	const invoiced = (gstRegistrationId: string | null, locationId: string | null, context: TransactionContext) =>
		service(app, DocumentNumbersService)
			.issue('taxInvoice', { date: new Date(), gstRegistrationId, holder: HELD }, context)
			.then(async (number) => {
				const date = new Date().toISOString().slice(0, 10);
				const row = { _id: number as never, number, date, locationId, status: 'issued' };
				const session = sessionFrom(context);
				await getMongoose().connection.collection('taxInvoices').insertOne(row, { session });
				return number;
			});
	const issued = (gstRegistrationId: string | null = null, locationId: string | null = null) =>
		steps().withTransaction((context) => invoiced(gstRegistrationId, locationId, context));
	/** The name an invoice prints, issued at a moment. */
	const printed = async (id: string, issuedAt: string, locationId: string | null = null) =>
		service(app, DocumentFormatsService).sellerOf({ doc: 'taxInvoice', id, locationId, issuedAt });
	const lines = async (action: string) => {
		const { items } = await service(app, AuditLogsService).list(AuditLogListQuery.parse({ action }));
		return items.map(({ diffs, metadata }) => ({ diffs, metadata }));
	};
	const logLines = 'company.profile.save';
	const both = async (one: () => Promise<unknown>) => {
		const done = await Promise.allSettled([one(), one()]);
		const lost = done.find((each): each is PromiseRejectedResult => each.status === 'rejected');
		return {
			won: done.filter((each) => each.status === 'fulfilled').length,
			lost: await refusal(Promise.reject(lost?.reason)),
		};
	};

	it('stays on the papers of its time, and the new one holds from its day', async () => {
		await issue('INV-1');
		at('2026-12-20T06:00:00.000Z');
		expect(await refusal(saveName(NEW, null))).toBe('detail_change_needed');
		const saved = await saveName(NEW, { kind: 'day', on: '2026-12-20' });
		expect(saved).toMatchObject({ legalName: NEW, names: [{ legalName: OLD }, { legalName: NEW }] });
		expect((await lines(logLines))[0]).toEqual({
			diffs: [{ field: 'legalName', before: OLD, after: NEW }],
			metadata: { change: 'day', on: '2026-12-20', reason: null },
		});
		expect((await printed('INV-1', '2026-12-01T06:00:00.000Z')).name).toBe(OLD);
		expect((await printed('INV-2', '2026-12-20T07:00:00.000Z')).name).toBe(NEW);
	});

	it('asks as well when the company is saved with its books, which are set up once it is answered', async () => {
		await issue('INV-1');
		at('2026-12-20T06:00:00.000Z');
		const { updatedAt: expectedUpdatedAt } = await company().profile();
		const withBooks = (change?: object) =>
			service(app, CompanyWithBooksService).save(
				{ profile: named(NEW), expectedUpdatedAt, ...(change ? { change: DetailChange.parse(change) } : {}) },
				owner,
			);
		const setUp = () => service(app, AccountsTemplatesService).booksSetUp();
		expect(await refusal(withBooks())).toBe('detail_change_needed');
		expect([(await company().profile()).legalName, await setUp()]).toEqual([OLD, false]);
		const saved = await withBooks({ kind: 'day', on: '2026-12-20' });
		expect(saved).toMatchObject({ legalName: NEW, names: [{ legalName: OLD }, { legalName: NEW }] });
		expect([await company().profile(), await setUp()]).toEqual([saved, true]);
		expect((await printed('INV-1', '2026-12-01T06:00:00.000Z')).name).toBe(OLD);
	});

	it('is saved once when Save is pressed twice at the same moment', async () => {
		await issue('INV-1');
		at('2026-12-20T06:00:00.000Z');
		const { updatedAt } = await company().profile();
		const twice = await both(() => saveName(NEW, { kind: 'day', on: '2026-12-20' }, updatedAt));
		expect(twice).toEqual({ won: 1, lost: 'company_profile_changed' });
		expect((await company().profile()).names).toHaveLength(2);
		expect(await lines(logLines)).toHaveLength(2);
	});

	it('leaves nothing behind when the save stops before its line in the edit log', async () => {
		await issue('INV-1');
		const before = await company().profile();
		at('2026-12-20T06:00:00.000Z');
		const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
		vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(saveName(NEW, { kind: 'day', on: '2026-12-20' })).rejects.toThrow('the server stopped');
		expect(await company().profile()).toEqual(before);
		expect(await lines(logLines)).toHaveLength(1);
	});

	it('asks after all when the first paper is issued while the page is being saved', async () => {
		const asked = meanwhile(papers(), 'carried', 'before', () => issue('INV-1'));
		expect(await refusal(saveName(NEW, null))).toBe('detail_change_needed');
		expect(asked.calls()).toBe(1);
		expect((await company().profile()).legalName).toBe(OLD);
	});

	it('asks after all when the first paper is issued after the papers were looked up', async () => {
		const asked = meanwhile(papers(), 'carried', 'after', () => issued());
		expect(await refusal(saveName(NEW, null))).toBe('detail_change_needed');
		// Both write the counter of the invoice's number, so the database ran the save once more, which found the invoice.
		expect(asked.calls()).toBe(2);
		expect((await company().profile()).legalName).toBe(OLD);
	});

	it('is on the first paper when that one is saved after it, and leaves no counter behind', async () => {
		const names: string[] = [];
		const counters = await SequenceModel.countDocuments({});
		await steps().withTransaction(async (context) => {
			const store = app.get<CompanyRepository>(COMPANY_REPOSITORY, { strict: false });
			names.push(String((await store.getProfile(context))?.legalName));
			if (names.length === 1) {
				await apart(() => saveName(NEW, null));
				expect(await SequenceModel.countDocuments({})).toBe(counters);
			}
			await invoiced(null, null, context);
		});
		expect(names).toEqual([OLD, NEW]);
		expect(await company().profile()).toMatchObject({ legalName: NEW });
		expect((await company().profile()).names).toBeUndefined();
	});

	it('goes on a paper that was ticked, and is refused when somebody has printed that paper meanwhile', async () => {
		await issue('INV-1');
		await issue('INV-2');
		at('2026-12-20T06:00:00.000Z');
		const slip = { kind: 'slip', reason: 'A letter was missing', putRight: ['taxInvoice:INV-2'] };
		const issuedAt = '2026-12-01T06:00:00.000Z';
		const printing = meanwhile(papers(), 'notHandedOut', 'before', () => printed('INV-2', issuedAt));
		expect(await refusal(saveName(NEW, slip))).toBe('detail_paper_handed_out');
		// The print wrote the row the slip was about to write, so the database ran the step once more, which saw it.
		expect(printing.calls()).toBe(2);
		expect((await company().profile()).names).toBeUndefined();
		// The other one hasn't been printed yet.
		await saveName(NEW, { ...slip, putRight: ['taxInvoice:INV-1'] });
		expect((await printed('INV-1', issuedAt)).name).toBe(NEW);
		expect((await printed('INV-2', issuedAt)).name).toBe(OLD);
	});

	it('gives a ticked paper the right name when it is being printed as the slip is saved', async () => {
		await issue('INV-1');
		at('2026-12-20T06:00:00.000Z');
		const slip = { kind: 'slip', reason: 'A letter was missing', putRight: ['taxInvoice:INV-1'] };
		const issuers = app.get<DocumentIssuerRepository>(DOCUMENT_ISSUER_REPOSITORY, { strict: false });
		// The print has read the old name and is about to keep it.
		const printing = meanwhile(issuers, 'keep', 'before', () => saveName(NEW, slip));
		const issuedAt = '2026-12-01T06:00:00.000Z';
		expect((await printed('INV-1', issuedAt)).name).toBe(NEW);
		expect(printing.calls()).toBe(2);
		expect((await printed('INV-1', issuedAt)).name).toBe(NEW);
	});

	it('takes back a name still to come once, and not one whose day has come', async () => {
		await issue('INV-1');
		await saveName(NEW, { kind: 'day', on: '2027-01-15' });
		const { names = [], updatedAt, legalName } = await company().profile();
		expect([legalName, names.length]).toEqual([OLD, 2]);
		const rowId = String(names[1]?.id);
		const undo = () => company().undoNames(rowId, OWNER_ID, true, updatedAt);
		at('2027-01-15T06:00:00.000Z');
		expect((await company().profile()).legalName).toBe(NEW);
		expect(await refusal(undo())).toBe('detail_has_begun');
		at('2026-12-02T06:00:00.000Z');
		const twice = await both(undo);
		expect(twice.won).toBe(1);
		expect(['company_profile_changed', 'detail_row_unknown']).toContain(twice.lost);
		expect((await company().profile()).names).toHaveLength(1);
		expect(await lines('company.names.undo')).toEqual([
			{ diffs: [{ field: 'legalName', before: NEW, after: OLD }], metadata: { on: '2027-01-15' } },
		]);
		expect(await refusal(company().undoNames(rowId, OWNER_ID, false, updatedAt))).toBe('company_edit_needed');
		await getMongoose().connection.collection('companyProfile').deleteMany({});
		expect(await refusal(company().undoNames(rowId, OWNER_ID, true, null))).toBe('detail_row_unknown');
	});

	it('stays when the first paper of its day is issued while it is being taken back', async () => {
		await issue('INV-1');
		await saveName(NEW, { kind: 'day', on: '2027-01-15' });
		const { names = [], updatedAt } = await company().profile();
		// The last second of the day before, in India: the undo finds a name still to come, and then the clock strikes twelve.
		at('2027-01-14T18:29:59.000Z');
		const allocator = app.get<NumberAllocatorPort>(NUMBER_ALLOCATOR, { strict: false });
		const met = meanwhile(allocator, 'meet', 'before', async () => {
			at('2027-01-14T18:30:01.000Z');
			await issued();
		});
		const undo = company().undoNames(String(names[1]?.id), OWNER_ID, true, updatedAt);
		expect(await refusal(undo)).toBe('detail_has_begun');
		expect(met.calls()).toBe(1);
		expect((await company().profile()).names).toHaveLength(2);
	});

	const terms = {
		from: '2026-04-01',
		kind: 'regular',
		scheme: 'monthly',
		compositionRatePercent: null,
		lastYearTurnoverINR: 1_000_000,
		eInvoice: false,
		eInvoiceThirtyDays: false,
		annualReturn: false,
		reconciliationStatement: false,
		hsnDigits: 4,
	};
	/** Saves the registration from the copy named, or from the one it has now. */
	const register = async (id: string | null, write: object, from?: string) =>
		company().saveRegistration(
			id,
			GstRegistrationWrite.parse({ gstin: gstin('19', PAN), legalName: OLD, terms, ...write }),
			true,
			() => 'gst_1',
			OWNER_ID,
			from ?? (await company().registrations()).find((row) => row.id === id)?.updatedAt ?? null,
		);
	const open = (write: object) =>
		LocationWrite.parse({
			name: 'Hatibagan store',
			shortCode: 'HAT',
			warehouse: true,
			store: true,
			address: '12 Example Street',
			city: 'Kolkata',
			pin: '700004',
			stateCode: '19',
			gstRegistrationId: 'gst_1',
			...write,
		});

	/** A location's form, filled from the copy it was opened with. */
	const over = ({ updatedAt: expectedUpdatedAt }: Location, write: object) =>
		LocationUpdate.parse({ ...open({}), ...write, expectedUpdatedAt });

	it('is kept with the registration, whose GSTIN stays once papers carry it', async () => {
		await register(null, {});
		const { id: locationId } = await locations().create(open({}), OWNER_ID);
		const other = gstin('19', PAN, '2');
		expect((await register('gst_1', { gstin: other })).gstin).toBe(other);
		const { updatedAt } = await register('gst_1', {});
		await issue('INV-1', locationId);
		at('2026-12-20T06:00:00.000Z');
		expect(await refusal(register('gst_1', { gstin: other }))).toBe('gst_registration_gstin_on_papers');
		const change = { kind: 'day', on: '2026-12-20' };
		const twice = await both(() => register('gst_1', { legalName: NEW, change }, updatedAt));
		expect(twice).toEqual({ won: 1, lost: 'gst_registration_changed' });
		const store = app.get<CompanyRepository>(COMPANY_REPOSITORY, { strict: false });
		expect(await store.getRegistration('gst_1')).toMatchObject({
			legalName: NEW,
			names: [{ legalName: OLD }, { legalName: NEW }],
		});
		expect((await lines('company.registration.save'))[0]).toMatchObject({
			metadata: { change: 'day', on: '2026-12-20' },
		});
	});

	it('leaves the GSTIN of a registration, and asks about a location, whose first paper is issued meanwhile', async () => {
		await register(null, {});
		const made = await locations().create(open({}), OWNER_ID);
		const first = meanwhile(papers(), 'carried', 'after', () => issued('gst_1', made.id));
		expect(await refusal(register('gst_1', { gstin: gstin('19', PAN, '2') }))).toBe(
			'gst_registration_gstin_on_papers',
		);
		expect(first.calls()).toBe(2);
		vi.restoreAllMocks();
		const other = await locations().create(open({ name: 'Garia store', shortCode: 'GAR' }), OWNER_ID);
		const second = meanwhile(papers(), 'carried', 'after', () => issued('gst_1', other.id));
		const moved = over(other, { name: 'Garia store', shortCode: 'GAR', address: '9 Example Lane' });
		expect(await refusal(locations().update(other.id, moved, OWNER_ID))).toBe('detail_change_needed');
		expect(second.calls()).toBe(2);
	});

	it('is kept with the location: its papers print the address of their own day', async () => {
		await register(null, {});
		const made = await locations().create(open({}), OWNER_ID);
		await issue('INV-1', made.id);
		at('2026-12-20T06:00:00.000Z');
		const moved = { address: '9 Example Lane', pin: '700006' };
		const save = (change: object | null) =>
			locations().update(made.id, over(made, { ...moved, phone: '9000000001', change }), OWNER_ID);
		expect(await refusal(save(null))).toBe('detail_change_needed');
		const twice = await both(() => save({ kind: 'day', on: '2026-12-20' }));
		expect(twice).toEqual({ won: 1, lost: 'stale_revision' });
		const [line] = await lines('settings.location.update');
		expect(line?.metadata).toMatchObject({ shortCode: 'HAT', change: 'day', on: '2026-12-20' });
		expect(line?.diffs.map(({ field }) => field).sort()).toEqual(['address', 'phone', 'pin']);
		const old = await printed('INV-1', '2026-12-01T06:00:00.000Z', made.id);
		const now = await printed('INV-2', '2026-12-20T07:00:00.000Z', made.id);
		expect([old, now].map(({ lines: printedLines }) => printedLines.join(' '))).toEqual([
			expect.stringContaining('12 Example Street'),
			expect.stringContaining('9 Example Lane'),
		]);
	});

	it('leaves the location whole when its save stops before the line in the edit log', async () => {
		await register(null, {});
		const made = await locations().create(open({}), OWNER_ID);
		const log = app.get<AuditLogRepository>(AUDIT_LOG_REPOSITORY, { strict: false });
		vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(locations().update(made.id, over(made, { address: '9 Example Lane' }), OWNER_ID)).rejects.toThrow(
			'the server stopped',
		);
		const store = app.get<LocationRepository>(LOCATION_REPOSITORY, { strict: false });
		expect(await store.get(made.id)).toMatchObject({
			address: '12 Example Street',
			updatedAt: made.updatedAt,
		});
		// With no paper yet a new address replaces the old one.
		const saved = await locations().update(made.id, over(made, { address: '9 Example Lane' }), OWNER_ID);
		expect([saved.address, saved.places]).toEqual(['9 Example Lane', undefined]);
	});

	describe('a form filled from an older copy', () => {
		const LATER = '2026-12-20T06:00:00.000Z';
		const shop = () => app.get<CompanyRepository>(COMPANY_REPOSITORY, { strict: false });

		it('is refused before anything is asked, for the company, a registration and a location', async () => {
			await register(null, {});
			const made = await locations().create(open({}), OWNER_ID);
			const registered = (await shop().getRegistration('gst_1'))?.updatedAt;
			const { updatedAt } = await company().profile();
			await issue('INV-1', made.id);
			at('2026-12-10T06:00:00.000Z');
			await saveName(OLD, null);
			await register('gst_1', { active: true });
			await locations().update(made.id, over(made, { phone: '9000000001' }), OWNER_ID);
			at(LATER);
			expect([
				await refusal(saveName(NEW, null, updatedAt)),
				await refusal(register('gst_1', { legalName: NEW }, registered)),
				await refusal(locations().update(made.id, over(made, { address: '9 Example Lane' }), OWNER_ID)),
			]).toEqual(['company_profile_changed', 'stale_revision', 'stale_revision']);
		});

		it('is refused the same when somebody saves between its reading and its step', async () => {
			await register(null, {});
			const made = await locations().create(open({}), OWNER_ID);
			await issue('INV-1', made.id);
			at(LATER);
			const places = app.get<LocationRepository>(LOCATION_REPOSITORY, { strict: false });
			const registered = (await shop().getRegistration('gst_1'))?.updatedAt;
			const { updatedAt } = await company().profile();
			const phone = over(made, { phone: '9000000001' });
			meanwhile(shop(), 'getProfile', 'after', () => saveName(OLD, null));
			expect(await refusal(saveName(NEW, null, updatedAt))).toBe('company_profile_changed');
			meanwhile(shop(), 'getRegistration', 'after', () => register('gst_1', { active: true }));
			expect(await refusal(register('gst_1', { legalName: NEW }, registered))).toBe('gst_registration_changed');
			meanwhile(places, 'get', 'after', () => locations().update(made.id, phone, OWNER_ID));
			const moved = over(made, { address: '9 Example Lane' });
			expect(await refusal(locations().update(made.id, moved, OWNER_ID))).toBe('stale_revision');
		});
	});
});
