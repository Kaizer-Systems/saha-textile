import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, MongoAuditLogRepository } from '@saha-textile/adapters-db-mongo';
import {
	AuditLogListQuery,
	type BusinessKind,
	CompanyProfileWrite,
	ImportBringIn,
	JournalVoucherWrite,
	LedgerWrite,
	LocationWrite,
	Partner,
	VoucherReverse,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	CompanyRepository,
	PeriodLockRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { AuditLogsService } from '../src/admin/audit-logs.service';
import { CompanyService } from '../src/company/company.service';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../src/infra/tokens';
import { BooksImportService } from '../src/ledger/books-import';
import { CompanyWithBooksService } from '../src/ledger/company-with-books';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, Books, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { nothingOfItStays } from './accuracy/line-with-step';
import { meanwhile } from './accuracy/meanwhile';

/**
 * The type of a company never changes once its books exist (developer, 31 Dec 2026: "no company conversion in the
 * middle should be allowed"), whichever way it is tried, on the whole API and the replica set: a company of another type
 * starts in a new system. Until then it may be chosen, and a slip put right. The first save of the page sets the books up
 * with the company, in one step.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_company_type_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/company-type-kept-replica-set.test.ts
 */
const DATABASE = 'saha_textile_company_type_test';
const PAN = 'AAAPS4321Q';
const START = '2026-04-01';
const DAY = '2026-04-10';
const LOCKED = 'kind_locked_books_exist';

describe.skipIf(!canRun())('the type of a company once its books exist', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const company = () => service(app, CompanyService);
	const ledger = () => service(app, LedgerService);

	/** Each case has a system of its own, with nothing in it. */
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-31T06:00:00.000Z'));
		app = await bootOn(DATABASE);
	}, 120_000);
	afterEach(async () => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		await app.close();
	});
	afterAll(() => shutDown(undefined));

	const partner = (id: string, name: string, pan: string, dpin: string) => ({
		id,
		name,
		pan,
		dpin,
		designated: true,
		profitSharePercent: 50,
	});
	const partners = [
		partner('p1', 'Rina Das', 'AAAPD1234K', '01234567'),
		partner('p2', 'Amit Sen', 'AAAPS1234L', '01234568'),
	];
	const director = (id: string, name: string, din: string) => ({ id, name, din, since: START });
	const directors = [director('d1', 'Rina Das', '01234567'), director('d2', 'Amit Sen', '01234568')];
	const cin = 'U17110WB2026PTC123456';
	/** What each type of company must have before it is saved. */
	const owners: Record<BusinessKind, object> = {
		proprietorship: { proprietor: { name: 'Rina Das', pan: PAN, openingCapitalINR: 0 } },
		partnership: { partners },
		llp: { partners, llpin: 'AAB-1234' },
		private_limited_opc: {
			directors: directors.slice(0, 1),
			shareholders: [{ id: 's1', name: 'Rina Das', shares: 10 }],
			nomineeName: 'Amit Sen',
			cin,
		},
		private_limited: { directors, cin },
	};
	const typed = (kind: BusinessKind, booksStartOn = START) =>
		CompanyProfileWrite.parse({
			kind,
			legalName: 'Saha Textile (type)',
			tradeName: 'Saha Textile',
			pan: PAN,
			booksStartOn,
			...owners[kind],
		});
	const saveAs = async (kind: BusinessKind) => {
		const saved = await company().profile();
		return company().saveProfile(typed(kind), OWNER_ID, true, saved.updatedAt);
	};
	/** "Save and set up the books", over the copy the page was filled from. */
	const saveWithBooks = (profile: CompanyProfileWrite, expectedUpdatedAt: string | null = null) =>
		service(app, CompanyWithBooksService).save({ profile, expectedUpdatedAt }, owner);
	/** What is put in once, on its first use, and stays: the templates the page shows, and the rule set a save reads. */
	const pageRead = async () => {
		await service(app, AccountsTemplatesService).library();
		await service(app, AccountsTemplatesService).ruleSetEntries('RS-YEARS');
	};
	/** How many lines of the edit log tell of each of these actions. */
	const lines = (...actions: string[]) =>
		Promise.all(actions.map((action) => AuditLogModel.countDocuments({ action })));
	const SAVED = ['company.profile.save', 'accounts.ledger.create', 'accounts.template.install'] as const;
	const kind = async () => (await company().profile()).kind;
	/** The owners' accounts and partners' ledgers the books hold, by name. */
	const ledgers = async () => (await ledger().chart()).ledgers.map(({ name }) => name);
	const store = async () =>
		(
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'One store',
					shortCode: 'ONE',
					warehouse: true,
					store: true,
					address: '2 Hatibagan Road',
					city: 'Kolkata',
					pin: '700004',
					stateCode: '19',
				}),
				OWNER_ID,
			)
		).id;
	const rentPaid = async () => {
		const locationId = await store();
		const idOf = (of: readonly { id: string; name: string }[], name: string) =>
			String(of.find((each) => each.name === name)?.id);
		const { ledgers: all } = await ledger().chart();
		return ledger().postByHand(
			JournalVoucherWrite.parse({
				kind: 'journal',
				date: DAY,
				narration: 'Rent the owner paid',
				lines: [
					{ ledgerId: idOf(all, 'Rent'), locationId, debitPaise: rs(1_000), creditPaise: 0 },
					{ ledgerId: idOf(all, 'Capital'), locationId, debitPaise: 0, creditPaise: rs(1_000) },
				],
				idempotencyKey: key(),
			}),
			owner,
		);
	};

	it('may be chosen, and a slip put right, while there are no books', async () => {
		await saveAs('proprietorship');
		expect((await saveAs('partnership')).kind).toBe('partnership');
		await saveAs('proprietorship');
		await ledger().setUpBooks(OWNER_ID);
		// From the set-up on it stays; the rest of the page is saved as before.
		expect(await refusal(saveAs('partnership'))).toBe(LOCKED);
		expect(await refusal(saveAs('llp'))).toBe(LOCKED);
		expect((await saveAs('proprietorship')).kind).toBe('proprietorship');
		expect(await refusal(ledger().setUpBooks(OWNER_ID))).toBe('books_already_set_up');
	});

	it('is saved with its books in one step, and refused in its last part it leaves nothing of either', async () => {
		await pageRead();
		const had = await lines(...SAVED);
		const first = () => saveWithBooks(typed('partnership'));
		// The last part is the lines of the partners' own ledgers.
		await nothingOfItStays([MongoAuditLogRepository.prototype, 'appendAll'], first);
		expect([(await company().profile()).updatedAt, await lines(...SAVED)]).toEqual([null, had]);
		expect(await service(app, AccountsTemplatesService).booksSetUp()).toBe(false);
		// The same form sent again is saved: a partnership's books whole, with nothing of another type's.
		expect(await first()).toMatchObject({ kind: 'partnership', booksStartOn: START });
		const held = await ledgers();
		expect(['Rina Das capital', 'Amit Sen capital'].map((name) => held.filter((one) => one === name))).toEqual([
			['Rina Das capital'],
			['Amit Sen capital'],
		]);
		expect([held.includes('Rent'), held.includes('Drawings')]).toEqual([true, false]);
		expect(await service(app, AccountsTemplatesService).booksSetUp()).toBe(true);
		expect(await refusal(saveAs('proprietorship'))).toBe(LOCKED);
	});

	it('is saved with its books once when the button is pressed twice at the same moment', async () => {
		await pageRead();
		const presses = await raceAtOnce(2, () => saveWithBooks(typed('partnership')));
		expect(presses.filter(({ ok }) => ok)).toHaveLength(1);
		const [lost] = presses.flatMap((one) => (one.ok ? [] : [one.error]));
		expect(await refusal(Promise.reject(lost))).toBe('company_profile_changed');
		const held = await ledgers();
		expect(held.filter((name) => name === 'Rina Das capital')).toHaveLength(1);
		const [saves, , installs] = await lines(...SAVED);
		const installed = await AuditLogModel.distinct('entityId', { action: 'accounts.template.install' });
		expect([saves, installs]).toEqual([1, installed.length]);
		// Pressed once more after its answer got lost: the page is asked to read again, and nothing changes.
		expect(await refusal(saveWithBooks(typed('partnership')))).toBe('company_profile_changed');
		expect(await lines(...SAVED)).toEqual([saves, expect.any(Number), installs]);
	});

	it('gets its books with a save that also moves the day they start, or keeps the day it had', async () => {
		const { updatedAt } = await saveAs('partnership');
		await pageRead();
		const later = () => saveWithBooks(typed('partnership', '2026-05-01'), updatedAt);
		await nothingOfItStays([MongoAuditLogRepository.prototype, 'appendAll'], later);
		expect((await company().profile()).booksStartOn).toBe(START);
		expect((await later()).booksStartOn).toBe('2026-05-01');
		expect(await service(app, AccountsTemplatesService).booksSetUp()).toBe(true);
	});

	it('is saved by itself when its books were set up meanwhile, and never as another type', async () => {
		// The books are set up whole by somebody else just after this save has read which charts to start from.
		const read = meanwhile(AccountsTemplatesService.prototype, 'startingChart', 'after', () =>
			ledger().setUpBooks(OWNER_ID),
		);
		expect(await refusal(saveWithBooks(typed('partnership')))).toBe(LOCKED);
		expect(read.calls()).toBeGreaterThan(1);
		const [, , installs] = await lines(...SAVED);
		expect((await saveWithBooks(typed('proprietorship'))).kind).toBe('proprietorship');
		expect(await lines(...SAVED)).toEqual([1, 0, installs]);
	});

	it('has no exception for a one person company that becomes a private limited one', async () => {
		await saveAs('private_limited_opc');
		await ledger().setUpBooks(OWNER_ID);
		expect(await refusal(saveAs('private_limited'))).toBe(LOCKED);
		expect(await kind()).toBe('private_limited_opc');
	});

	it('stays when the books are set up while another type is being saved', async () => {
		await saveAs('proprietorship');
		// The books are set up whole just after the save has asked whether there are any.
		const asked = meanwhile(AccountsTemplatesService.prototype, 'booksSetUp', 'after', () =>
			ledger().setUpBooks(OWNER_ID),
		);
		expect(await refusal(saveAs('partnership'))).toBe(LOCKED);
		expect(asked.calls()).toBeGreaterThan(1);
		expect([await kind(), (await ledgers()).includes('Capital')]).toEqual(['proprietorship', true]);
	});

	it('is the one the books are set up for when it is changed while they are being set up', async () => {
		await saveAs('proprietorship');
		// Another type is saved whole just after the set-up has read which charts to start from.
		const read = meanwhile(AccountsTemplatesService.prototype, 'startingChart', 'after', () =>
			saveAs('partnership'),
		);
		await ledger().setUpBooks(OWNER_ID);
		expect(read.calls()).toBeGreaterThan(1);
		// The partnership's own, and nothing of the chart that was read first: that ledger is a proprietor's.
		const held = await ledgers();
		const ofEach = ["Interest on partners' capital", 'Rina Das capital', 'Interest on capital'];
		expect([await kind(), ofEach.map((name) => held.includes(name))]).toEqual(['partnership', [true, true, false]]);
		expect(await refusal(saveAs('proprietorship'))).toBe(LOCKED);
	});

	it('is set up once by two people at the same moment, each partner with one capital account', async () => {
		await saveAs('partnership');
		const both = await Promise.allSettled([ledger().setUpBooks(OWNER_ID), ledger().setUpBooks(OWNER_ID)]);
		expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		const lost = both.find((one): one is PromiseRejectedResult => one.status === 'rejected');
		expect(await refusal(Promise.reject(lost?.reason))).toBe('books_already_set_up');
		expect((await ledgers()).filter((name) => name === 'Rina Das capital')).toHaveLength(1);
	});

	it('stays once an entry stands in the books, set up or not', async () => {
		await saveAs('proprietorship');
		const voucher = await rentPaid();
		expect(await refusal(saveAs('partnership'))).toBe(LOCKED);
		expect(await kind()).toBe('proprietorship');
		// Taken back on its own day, it is as if it never was: a slip can still be put right.
		vi.setSystemTime(new Date(`${DAY}T06:00:00.000Z`));
		await ledger().reverseEntry(
			voucher.id,
			VoucherReverse.parse({ date: DAY, reason: 'Typed in the wrong place', idempotencyKey: key() }),
			owner,
		);
		expect((await saveAs('partnership')).kind).toBe('partnership');
	});

	it('stays once balances were brought in from another program', async () => {
		await saveAs('proprietorship');
		const locationId = await store();
		await service(app, BooksImportService).bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: START,
				fileName: 'tally.csv',
				text: ['Ledger,Group,Debit,Credit', 'Capital,Capital Account,,500', 'Bela,Sundry Creditors,500,'].join(
					'\n',
				),
				locationId,
			}),
			owner,
		);
		expect(await refusal(saveAs('partnership'))).toBe(LOCKED);
	});

	it('is chosen freely the first time, whatever stands in the books: nobody has said it yet', async () => {
		await rentPaid();
		expect((await saveAs('partnership')).kind).toBe('partnership');
	});

	/** What a conversion wrote before 31 Dec 2026: its opening voucher, the months it locked, the kind and its line. */
	const convertedBefore = async () => {
		const rent = await rentPaid();
		const books = new Books(app);
		await books.load();
		const { groups } = await ledger().chart();
		const groupId = String(groups.find((group) => group.systemKey === 'capital_account')?.id);
		const capital = await ledger().addLedger(LedgerWrite.parse({ name: 'Rina Das capital', groupId }), OWNER_ID);
		const store = <T>(token: string | symbol) => app.get<T>(token, { strict: false });
		const locationId = String(rent.lines[0]?.locationId);
		const at = '2026-10-01T06:00:00.000Z';
		const voucher = await store<TransactionManagerPort>(TRANSACTION_MANAGER).withTransaction(async (context) => {
			const posted = await ledger().post(
				{
					kind: 'opening',
					date: '2026-10-01',
					narration: 'Opening balances after converting to partnership',
					source: { type: 'convert', id: 'convert:2026-09-30' },
					idempotencyKey: 'convert:2026-09-30',
					lines: [
						{ ledger: { id: books.ledgerId('Capital') }, locationId, debitPaise: rs(1_000) },
						{ ledger: { id: capital.id }, locationId, creditPaise: rs(1_000) },
					],
				},
				context,
				OWNER_ID,
			);
			await store<PeriodLockRepository>(PERIOD_LOCK_REPOSITORY).save(
				(['sales', 'purchases', 'journal'] as const).map((part) => ({
					month: '2026-09',
					part,
					state: 'locked' as const,
					reason: 'Converted to partnership',
					by: OWNER_ID,
					at,
					reopenedOn: null,
				})),
				undefined,
				context,
			);
			return posted;
		});
		const company = store<CompanyRepository>(COMPANY_REPOSITORY);
		const before = await company.getProfile();
		if (!before) throw new Error('no company saved');
		await company.saveProfile(
			{ ...before, kind: 'partnership', partners: partners.map((one) => Partner.parse(one)), updatedAt: at },
			before.updatedAt,
		);
		await store<AuditLogRepository>(AUDIT_LOG_REPOSITORY).append({
			id: 'aud_converted',
			actorUserId: OWNER_ID,
			targetUserId: null,
			audience: 'admin',
			action: 'company.convert',
			entityType: 'company',
			entityId: null,
			severity: 'info',
			retentionTier: 'books',
			diffs: [{ field: 'kind', before: 'proprietorship', after: 'partnership' }],
			metadata: { lastDay: '2026-09-30', voucherId: voucher.id, months: 1 },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: at,
		});
		return { books, voucher };
	};

	it('was changed in older books: their voucher, locks and edit log still read, and it changes no more', async () => {
		await saveAs('proprietorship');
		await ledger().setUpBooks(OWNER_ID);
		const { books, voucher } = await convertedBefore();
		expect(await ledger().voucher(voucher.id)).toMatchObject({
			kind: 'opening',
			source: { type: 'convert', id: 'convert:2026-09-30' },
			totalPaise: rs(1_000),
		});
		expect((await ledger().history(voucher.id)).versions.map(({ id }) => id)).toEqual([voucher.id]);
		const listed = await ledger().vouchers({
			from: '2026-10-01',
			to: '2026-10-31',
			kinds: [],
			search: '',
			page: 1,
			pageSize: 50,
		});
		expect(listed.items.map(({ id }) => id)).toEqual([voucher.id]);
		expect(await books.trial('2026-10-01')).toEqual({ Rent: rs(1_000), 'Rina Das capital': -rs(1_000) });
		const grid = await ledger().periodGrid('2026-12-31');
		expect(
			grid.locks.filter(({ month }) => month === '2026-09').map(({ state, reason }) => [state, reason]),
		).toEqual(Array(3).fill(['locked', 'Converted to partnership']));
		// The opening the conversion wrote says where nothing starts: the books' own start stays.
		expect((await company().booksStart()).booksStartOn).toBe(START);
		// Governance › Audit still lists it, with who and what.
		const { items } = await service(app, AuditLogsService).list(
			AuditLogListQuery.parse({ action: 'company.convert' }),
		);
		expect(items).toMatchObject([
			{ actorUserId: OWNER_ID, diffs: [{ field: 'kind', before: 'proprietorship', after: 'partnership' }] },
		]);
		expect((await saveAs('partnership')).kind).toBe('partnership');
		expect(await refusal(saveAs('proprietorship'))).toBe(LOCKED);
	});
});
