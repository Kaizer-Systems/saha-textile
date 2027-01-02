import {
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoAuditLogRepository,
	MongoDocumentLockRepository,
	MongoGeneralLedgerRepository,
	MongoGstReturnRepository,
	MongoOldDayRepository,
	MongoTdsRepository,
	MongoTransactionManager,
	MongoYearCloseRepository,
	SYSTEM_ROLE_IDS,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminUser,
	AdminUserRoleAssignment,
	GstReturnFiling,
	TdsDeduction,
	TdsReceivable,
	type AccountGroup,
} from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { RecurringService } from '../src/assets/recurring.service';
import { DocumentLockAsksController } from '../src/ledger/edit-log';
import { LedgerService } from '../src/ledger/ledger.service';
import { OldDaysService } from '../src/ledger/old-days';
import { RolesService } from '../src/ledger/roles';
import { TdsFilingService } from '../src/ledger/tds-filing.service';
import { TdsService } from '../src/ledger/tds.service';
import { YearCloseService } from '../src/ledger/year-close';
import { bootOn, canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { oneStore, ONE_STORE_GSTIN } from './accuracy/one-store';

/**
 * What a person changes in the books and its line in the edit log are saved together, on the whole API and the replica
 * set (`oneWithItsLine`): the line refused, not one document is changed, so nothing in the books is ever there without
 * who did it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_books_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-books-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_books_test';
const NOW = new Date('2027-06-01T05:00:00.000Z');
const AT = NOW.toISOString();
const SECOND = 'adm_second';
const PAPER = { documentType: 'creditNote', documentId: 'cn_lines' };
/** The role that is moved, from the ledger the books start with to the bank's. */
const ROLE = 'rounding_off';

describe.skipIf(!canRun())('a change in the books and its line in the edit log', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let bankId = '';
	let storeId = '';
	let gstRegistrationId = '';
	let group: AccountGroup;

	const books = new MongoGeneralLedgerRepository();
	const locks = new MongoDocumentLockRepository();
	const tds = new MongoTdsRepository();
	const years = new MongoYearCloseRepository();
	const ledger = () => service(app, LedgerService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ bankId, storeId, registrationId: gstRegistrationId } = await oneStore(app, '2025-04-01'));
		group = (await books.chart()).groups.find((one) => one.systemKey === 'indirect_expenses') as AccountGroup;
		// A second person who may lock months, so that a closed year waits for their answer.
		await new MongoAdminUserRepository().save(
			AdminUser.parse({
				id: SECOND,
				email: 'second@example.test',
				displayName: 'Second',
				role: 'admin',
				status: 'active',
			}),
		);
		await new MongoAdminUserRoleAssignmentRepository().assign(
			AdminUserRoleAssignment.parse({
				id: 'ura_second',
				userId: SECOND,
				roleId: SYSTEM_ROLE_IDS.administrator,
				assignedAt: AT,
			}),
		);
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	const linesOf = async (action: string) =>
		(await new MongoAuditLogRepository().list({ action, page: 1, pageSize: 100 })).total;

	const named = async (name: string) => (await books.chart()).ledgers.filter((one) => one.name === name).length;
	/** The one ledger that plays the role; null when none does, or several. */
	const holder = async () =>
		(await service(app, RolesService).rows()).find(({ key }) => key === ROLE)?.holderId ?? null;

	it('a group and a ledger a person adds, and a ledger they rename', async () => {
		await oneWithItsLine('accounts.group.create', () =>
			ledger().addGroup({ name: 'Shop costs', parentId: group.id }, OWNER_ID),
		);
		const write = { groupId: group.id, active: true, expectedUpdatedAt: null };
		const added = await oneWithItsLine('accounts.ledger.create', () =>
			ledger().addLedger({ ...write, name: 'Tea and water' }, OWNER_ID),
		);
		await oneWithItsLine('accounts.ledger.update', () =>
			ledger().saveLedger(added.done.id, { ...write, name: 'Staff tea' }, OWNER_ID),
		);
		expect([await named('Tea and water'), await named('Staff tea')]).toEqual([0, 1]);
	});

	it('a ledger made for a role: its line stays with it when the entry it was made for is refused', async () => {
		const make = () => ledger().ensureRoleLedger('lines_role', 'Made for a role', 'indirect_expenses', OWNER_ID);
		const made = async () => [await named('Made for a role'), await linesOf('accounts.ledger.create')];
		const [, lines] = (await made()) as [number, number];
		let id = '';
		await expect(
			new MongoTransactionManager().withTransaction(async () => {
				id = await make();
				throw new Error('the entry was refused');
			}),
		).rejects.toThrow('the entry was refused');
		expect(await made()).toEqual([1, lines + 1]);
		// The next entry finds it, and writes no second line.
		expect(await make()).toBe(id);
		expect(await made()).toEqual([1, lines + 1]);
		await oneWithItsLine('accounts.ledger.create', () =>
			ledger().ensureRoleLedger('lines_role_two', 'Made for another', 'indirect_expenses', OWNER_ID),
		);
	});

	it('a role moved to another ledger: at no moment is there no ledger that plays it', async () => {
		const old = await holder();
		expect(old).toBeTruthy();
		const point = () => service(app, RolesService).point(ROLE, { ledgerId: bankId }, owner);
		// Stopped between the two saves: the old ledger plays the role as before.
		const change = MongoGeneralLedgerRepository.prototype.changeLedger;
		vi.spyOn(MongoGeneralLedgerRepository.prototype, 'changeLedger').mockImplementation(async function (
			this: MongoGeneralLedgerRepository,
			...args
		) {
			if (args[0].id === bankId) throw new Error('the server stopped');
			return change.apply(this, args);
		});
		await expect(point()).rejects.toThrow('the server stopped');
		expect(await holder()).toBe(old);
		vi.restoreAllMocks();
		await oneWithItsLine('accounts.role.point', point);
		expect(await holder()).toBe(bankId);
	});

	it('a voucher draft kept, changed and thrown away', async () => {
		const write = {
			kind: 'journal' as const,
			date: '2027-05-31',
			narration: 'Rent',
			lines: [],
			reverseOn: null,
			attachments: [],
			expectedUpdatedAt: null,
		};
		const { done: draft, line } = await oneWithItsLine('accounts.draft.add', () =>
			ledger().saveDraft(null, write, owner),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityType: 'voucherDraft', entityId: draft.id });
		const changed = await oneWithItsLine('accounts.draft.change', () =>
			ledger().saveDraft(
				draft.id,
				{ ...write, narration: 'Rent for May', expectedUpdatedAt: draft.updatedAt },
				owner,
			),
		);
		expect(changed.line.diffs).toEqual([{ field: 'narration', before: 'Rent', after: 'Rent for May' }]);
		await oneWithItsLine('accounts.draft.delete', () => ledger().deleteDraft(draft.id, owner));
		expect(await books.getDraft(draft.id)).toBeNull();
	});

	it('a recurring entry added, changed, a missed day of it answered, and removed', async () => {
		const recurring = () => service(app, RecurringService);
		const write = {
			what: 'Shop rent',
			party: 'Bose Properties',
			kind: 'journal' as const,
			every: 'monthDay' as const,
			day: 5,
			lines: [{ ledgerId: bankId, locationId: storeId, debitPaise: 0, creditPaise: 0, narration: '' }],
			reverseNextDay: false,
			startOn: '2027-06-01',
			endOn: null,
			active: true,
		};
		const { done: entry, line } = await oneWithItsLine('accounts.recurring.add', () =>
			recurring().create(write, owner, NOW),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: entry.id, metadata: { what: 'Shop rent' } });
		// Changed after two of its days went by without a draft: it says which.
		const later = new Date('2027-07-06T05:00:00.000Z');
		const changed = await oneWithItsLine('accounts.recurring.change', () =>
			recurring().update(entry.id, { ...write, version: entry.version }, owner, later),
		);
		expect(changed.done.missedOn).toEqual(['2027-06-05', '2027-07-05']);
		expect(changed.line.diffs).toContainEqual({
			field: 'missedOn',
			before: [],
			after: ['2027-06-05', '2027-07-05'],
		});
		const made = await oneWithItsLine('accounts.recurring.missed', () =>
			recurring().answerMissed(entry.id, { day: '2027-06-05', make: true, version: 1 }, owner, later),
		);
		expect(await books.getDraft(made.done.lastDraftId ?? '')).toMatchObject({ date: '2027-06-05' });
		const letGo = await oneWithItsLine('accounts.recurring.missed', () =>
			recurring().answerMissed(entry.id, { day: '2027-07-05', make: false, version: 2 }, owner, later),
		);
		expect(letGo.done).toMatchObject({ missedOn: [], lastDraftId: made.done.lastDraftId });
		await oneWithItsLine('accounts.recurring.delete', () => recurring().remove(entry.id, owner));
		await expect(recurring().remove(entry.id, owner)).rejects.toThrow('recurring_entry_not_found');
	});

	it('a document somebody is asked to let go, and one taken over from them', async () => {
		const { documentType, documentId } = PAPER;
		await ledger().lockDocument(documentType, documentId, { ...owner, userId: SECOND });
		const held = () => locks.get(documentType, documentId);
		await oneWithItsLine('document.lock.ask_release', () =>
			service(app, DocumentLockAsksController).askRelease(PAPER, owner),
		);
		expect(await held()).toMatchObject({ holderId: SECOND, releaseAskedBy: 'Owner' });
		await oneWithItsLine('document.lock.take_over', () =>
			ledger().takeOverDocument(documentType, documentId, owner),
		);
		expect(await held()).toMatchObject({ holderId: OWNER_ID });
	});

	it('an entry on an old day signed off', async () => {
		// Marked filed on a day inside its own month, by the page as it was before the date rules.
		await new MongoGstReturnRepository().insert(
			GstReturnFiling.parse({
				gstRegistrationId,
				gstin: ONE_STORE_GSTIN,
				returnType: 'GSTR-1',
				month: '2026-05',
				arn: 'AA1905261234568',
				filedOn: '2026-05-20',
				at: AT,
			}),
		);
		const id = `gstFiling:${gstRegistrationId}:GSTR-1:2026-05`;
		await oneWithItsLine('accounts.old_day.signed_off', () =>
			service(app, OldDaysService).signOff({ id, reason: 'Filed on 11 June 2026.' }, owner, NOW),
		);
		expect((await new MongoOldDayRepository().signOffs()).map((one) => one.id)).toEqual([id]);
	});

	it('a TDS return marked filed, and what a 26AS file ticks', async () => {
		await tds.insertDeduction(
			TdsDeduction.parse({
				id: 'tdd_lines',
				date: '2026-05-05',
				supplierId: 'sup_lines',
				partyName: 'Bengal Carriers',
				partyPan: 'AAAPT4321Q',
				key: 'contractor_other_payment',
				code: '393',
				name: 'Contractor, others',
				baseINR: 50_000,
				ratePercent: 2,
				amountINR: 1_000,
				noPan: false,
				source: { type: 'expenseBillPayment', id: 'pay_lines', number: 'PV/26-27/000001' },
				// Entered before the return was filed, so the return holds it.
				createdAt: '2026-05-05T05:00:00.000Z',
				createdBy: null,
			}),
		);
		const filing = {
			quarter: '2026-Q1',
			filed: 0,
			receipt: '123456789012345',
			filedOn: '2026-07-20',
			acknowledgement: null,
			count: 1,
			amountINR: 1_000,
		};
		await oneWithItsLine('tds.return.filed', () => service(app, TdsFilingService).mark(filing, owner, NOW));
		expect((await tds.filings()).map(({ quarter }) => quarter)).toEqual(['2026-Q1']);

		const receivable = (id: string, date: string, amountINR: number) =>
			TdsReceivable.parse({
				id,
				date,
				businessId: 'biz_lines',
				partyName: 'Bharat Weaves Pvt Ltd',
				section: '194Q',
				amountINR,
				receiptId: `rc_${id}`,
				receiptNumber: 'RC/26-27/000004',
				createdAt: AT,
				createdBy: null,
			});
		await tds.insertReceivable(receivable('tdr_one', '2026-11-12', 50));
		await tds.insertReceivable(receivable('tdr_two', '2026-11-20', 70));
		const content = [
			'^PART-I - Details of Tax Deducted at Source^',
			'1^BHARAT WEAVES PRIVATE LIMITED^CALB12345C^^^^^120000.00^120.00^120.00^',
			'^1^194Q^12-Nov-2026^F^28-Jan-2027^-^50000.00^50.00^50.00^',
			'^2^194Q^20-Nov-2026^F^28-Jan-2027^-^70000.00^70.00^70.00^',
		].join('\n');
		// Both of the file's ticks and their line are one: the line refused, neither is kept.
		await oneWithItsLine('tds.receivable.import', () =>
			service(app, TdsService).importStatement({ fileName: '26AS.txt', content }, OWNER_ID, NOW),
		);
		expect((await tds.receivables('2026-11-01', '2026-11-30')).map(({ in26as }) => in26as)).toEqual([true, true]);
	});

	it('a closed year asked to reopen, the answer to it, and the year marked finalised', async () => {
		const year = '2025-26';
		await years.save({
			year,
			accrualsConfirmedBy: OWNER_ID,
			accrualsConfirmedAt: AT,
			suspenseNote: '',
			closingVoucherId: null,
			profitPaise: 0,
			closedBy: OWNER_ID,
			closedAt: AT,
			updatedAt: AT,
		});
		const close = () => service(app, YearCloseService);
		await oneWithItsLine('accounts.year.reopen_asked', () =>
			close().askReopen(year, { reason: 'A March bill was left out' }, owner, NOW),
		);
		const requestId = (await years.get(year))?.reopenRequest?.id as string;
		const answer = { requestId, approve: false, reason: 'It goes in this year instead' };
		await oneWithItsLine('accounts.year.reopen_refused', () =>
			close().answerReopen(year, answer, { ...owner, userId: SECOND }, NOW),
		);
		const paper = { basis: 'audited', on: '2026-09-20', reference: 'UDIN 26000001ABCDEF1234' } as const;
		await oneWithItsLine('accounts.year.finalised', () => close().finalise(year, paper, owner, NOW));
		expect(await years.get(year)).toMatchObject({ finalised: { reference: paper.reference } });
	});
});
