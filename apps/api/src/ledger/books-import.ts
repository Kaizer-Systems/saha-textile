import { createHash, randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RouteConfig } from '@nestjs/platform-fastify';
import {
	BOOKS_PAISE_MAX,
	BooksImport,
	IMPORT_BODY_MAX_BYTES,
	IMPORT_ROWS_MAX,
	ImportBringIn,
	ImportInput,
	LEDGER_NAME_MAX,
	LEDGER_NAME_MIN,
	LINE_NARRATION_MAX,
	VOUCHER_BYTES_MAX,
	VOUCHER_LINE_BYTES,
	VoucherKind,
	type ChartOfAccounts,
	type ImportPreview,
	type Ledger,
} from '@saha-textile/contracts';
import {
	importBalancesText,
	importCheck,
	importRowCount,
	importTooMuch,
	istDay,
	matchLedgers,
	monthOf,
	monthsBetween,
	openingLines,
	parseTallyMasters,
	parseTemplateCsv,
	type AuditLogRepository,
	type BooksImportRepository,
	type GeneralLedgerRepository,
	type ImportedLedger,
	type LedgerMatch,
	type LocationRepository,
	type TransactionContext,
	type TransactionManagerPort,
	dayBefore,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	AUDIT_LOG_REPOSITORY,
	BOOKS_IMPORT_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { CompanyService } from '../company/company.service';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService } from './ledger.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** A name far too long, as far as a refusal needs it to be found in the file. */
const shortened = (name: string) => (name.length > LEDGER_NAME_MAX ? `${name.slice(0, LEDGER_NAME_MAX)}…` : name);

/** The file read into ledgers: a Tally masters export, or a trial balance in our template's columns. */
export function readFile(input: Pick<ImportInput, 'source' | 'text'>): ImportedLedger[] {
	return input.source === 'tally_xml' ? parseTallyMasters(input.text) : parseTemplateCsv(input.text);
}

/** The person's choices laid over the matches: a ledger chosen, or a group to make a new ledger in. */
export function applyChoices(matches: readonly LedgerMatch[], choices: ImportBringIn['choices']): LedgerMatch[] {
	const chosen = new Map(choices.map((c) => [c.name, c]));
	return matches.map((m) => {
		const c = chosen.get(m.name);
		if (!c || (!c.ledgerId && !c.groupKey)) return m;
		return c.ledgerId
			? { ...m, how: 'by_name', ledgerId: c.ledgerId, groupKey: null }
			: { ...m, how: 'new', ledgerId: null, groupKey: c.groupKey };
	});
}

/** An import as it is stored, with how many entries the books held when it came in. */
type Kept = BooksImport & { vouchersAtImport: number };

/** What one line of the opening journal and a ledger made for it hold, as their contracts say. */
const OPENING_LIMITS = {
	paise: BOOKS_PAISE_MAX,
	bytes: VOUCHER_BYTES_MAX,
	lineBytes: VOUCHER_LINE_BYTES,
	narration: LINE_NARRATION_MAX,
	ledgerName: { min: LEDGER_NAME_MIN, max: LEDGER_NAME_MAX },
};

/**
 * The import routes read a whole file as text, so they alone take a larger request than the API's ordinary limit
 * (`bodyLimitFromRouteConfig` in the API's start-up reads this off the route).
 */
const IMPORT_ROUTE = { bodyLimit: IMPORT_BODY_MAX_BYTES };

/**
 * Bring your books in (accounts brief I1, W1–W3): a TallyPrime masters export or a trial balance in our template read
 * into ledgers, matched to ours, checked, then brought in as one opening journal dated the day before the books start,
 * with the new ledgers in the same step. Nothing is saved until "Bring in"; the import can be undone (super admin) until
 * the next entry is posted. The same balances (for the same start day and location) stand once: a second click, a
 * retry or the same file again is refused while the first import stands, and is taken again after its undo.
 */
@Injectable()
export class BooksImportService {
	constructor(
		@Inject(BOOKS_IMPORT_REPOSITORY) private readonly store: BooksImportRepository,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'listVouchers'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'get'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			'chart' | 'ledgersFor' | 'post' | 'reverse' | 'refuseOpeningOnceFinal' | 'savedUnlessPosted'
		>,
		/** DT-03: the opening balances and Settings › Company name one books start day. */
		@Inject(CompanyService) private readonly company: Pick<CompanyService, 'startBooksFor'>,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/**
	 * The file read, once its rows are counted: a file of 5 MB can have two hundred thousand of them, which this copy of the
	 * API has no memory to read and the database none to save in one step.
	 */
	private read(input: Pick<ImportInput, 'source' | 'text'>): ImportedLedger[] {
		if (importRowCount(input.text, input.source === 'tally_xml') > IMPORT_ROWS_MAX)
			throw new BadRequestException(accountsRefusal('import_too_many_rows', { limit: IMPORT_ROWS_MAX }));
		const rows = readFile(input);
		if (!rows.length) throw refuse('import_nothing_read');
		return rows;
	}

	/** The file's rows with their places, or the refusal of what one opening journal can't hold. */
	private preview(rows: readonly ImportedLedger[], matches: readonly LedgerMatch[]): ImportPreview {
		const tooMuch = importTooMuch(rows, matches, OPENING_LIMITS);
		if (tooMuch) {
			const { code, ...figures } = tooMuch;
			throw new BadRequestException(
				accountsRefusal(
					code,
					'name' in figures ? { ...figures, name: shortened(figures.name) } : { ...figures },
				),
			);
		}
		const check = importCheck(rows, matches);
		return {
			rows: rows.map((r, i) => ({ ...r, ...(matches[i] as LedgerMatch) })),
			matched: matches.filter((m) => m.how !== 'choose').length,
			toCheck: matches.filter((m) => m.how === 'choose' || m.how === 'new').length,
			...check,
		};
	}

	/**
	 * W2–W3: what the file holds, where each ledger goes, and the checks. Nothing is saved. Books whose first year is
	 * closed take no more balances, which is said here, before the person matches a single ledger.
	 */
	async check(input: ImportInput): Promise<ImportPreview> {
		await this.ledger.refuseOpeningOnceFinal(null);
		const rows = this.read(input);
		return this.preview(rows, matchLedgers(rows, await this.ledger.chart()));
	}

	/** Where each row goes with the person's choices, or why the file can't be brought in as it stands. */
	private placed(
		rows: readonly ImportedLedger[],
		choices: ImportBringIn['choices'],
		chart: ChartOfAccounts,
	): { matches: LedgerMatch[]; debitPaise: number } {
		const matches = applyChoices(matchLedgers(rows, chart), choices);
		const { toChoose, balanced, debitPaise } = this.preview(rows, matches);
		if (toChoose) throw refuse('import_ledgers_to_choose');
		if (!balanced) throw refuse('import_not_balanced');
		if (!debitPaise) throw refuse('import_nothing_to_bring');
		return { matches, debitPaise };
	}

	/**
	 * The opening journal's lines, each to its ledger. The rows are matched again on the chart as the step finds it, so a
	 * ledger somebody made since the check is used. The ledgers the file adds are made with the step (`ledgersFor`).
	 */
	private async opening(
		rows: readonly ImportedLedger[],
		choices: ImportBringIn['choices'],
		by: string | null,
		context: TransactionContext,
	): Promise<{ lines: ReturnType<typeof openingLines>; made: Ledger[] }> {
		const chart = await this.ledger.chart();
		const { matches } = this.placed(rows, choices, chart);
		const groups = new Map(chart.groups.map((group) => [group.systemKey, group]));
		const wanted = matches.map((m, i) => {
			const { name, openingPaise } = rows[i] as ImportedLedger;
			if (m.ledgerId || !m.groupKey || !openingPaise) return null;
			const group = groups.get(m.groupKey);
			if (!group) throw refuse('import_group_unknown');
			return { name, group };
		});
		const { ids, made } = await this.ledger.ledgersFor(wanted, by, context);
		const lines = openingLines(
			rows,
			matches.map((m, i) => m.ledgerId ?? ids[i] ?? null),
			matches.map((m) => m.how === 'party'),
		);
		return { lines, made };
	}

	/**
	 * The entries saved so far, read outside the caller's step and so without its own. It is what the books hold and not a
	 * number kept for the import: an entry of another books year has a count of its own and waits for nobody here, so one
	 * being saved at this very moment may be missing. The import then counts it as posted after itself.
	 */
	private async voucherCount(): Promise<number> {
		const found = await this.books.listVouchers({
			from: '0001-01-01',
			to: '9999-12-31',
			kinds: VoucherKind.options,
			search: '',
			page: 1,
			pageSize: 1,
		});
		return found.total;
	}

	/** W3 Bring in: new ledgers made, then one opening journal in one transaction. */
	async bringIn(write: ImportBringIn, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await this.ledger.refuseOpeningOnceFinal(null);
		await checkDay(this.dates, 'booksImport.startOn', write.startOn, principal, { now, path: 'startOn' });
		const rows = this.read(write);
		const { debitPaise } = this.placed(rows, write.choices, await this.ledger.chart());
		if (!(await this.locations.get(write.locationId))) throw refuse('location_unknown');
		// Once only: what this import brings in, named by a hash of its start day, location and balances. An import
		// that stands with the same name already brought these balances in.
		const balancesKey = createHash('sha256')
			.update(importBalancesText(rows, write.startOn, write.locationId))
			.digest('hex');
		if ((await this.store.list()).some((kept) => !kept.undoneAt && kept.balancesKey === balancesKey))
			throw new ConflictException(accountsRefusal('import_already_brought_in'));
		const by = principal?.userId ?? null;
		// The day the books start is one day: set from this import when none is set, refused when another is. It is saved
		// before the transaction below, because the posting reads it with a read of its own; should the posting then
		// fail, the day stands unconfirmed and can be changed on Settings › Company.
		await this.company.startBooksFor(write.startOn, by);
		const id = `imp_${randomUUID()}`;
		// The new ledgers, the opening journal and the import's own record stand together or not at all: the record carries
		// the once-only key, so when two are sent at the same moment the second's save is refused, and its journal and its
		// ledgers leave with it.
		return this.transactions
			.withTransaction(async (context) => {
				const { lines, made } = await this.opening(rows, write.choices, by, context);
				const voucher = await this.ledger.post(
					{
						kind: 'journal',
						date: dayBefore(write.startOn),
						narration: `Opening balances brought in${write.fileName ? ` from ${write.fileName}` : ''}`,
						source: { type: 'import', id, number: null },
						idempotencyKey: `booksImport:${id}`,
						mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						lines: lines.map(({ ledgerId, ...rest }) => ({
							ledger: { id: ledgerId },
							locationId: write.locationId,
							...rest,
						})),
					},
					context,
					by,
					made,
				);
				const vouchersAtImport = await this.voucherCount();
				const kept: Kept = {
					id,
					source: write.source,
					fileName: write.fileName,
					startOn: write.startOn,
					locationId: write.locationId,
					voucherId: voucher.id,
					ledgersMade: made.map((ledger) => ledger.id),
					debitPaise,
					createdBy: by,
					createdAt: now.toISOString(),
					undoneAt: null,
					undoneBy: null,
					// Written once here with the import and never changed after.
					balancesKey,
					vouchersAtImport,
				};
				await this.store.save(kept, context);
				await this.log(
					'accounts.import',
					by,
					id,
					{ source: write.source, ledgers: rows.length, made: made.length },
					context,
				);
				return kept;
			})
			.catch((error: unknown) => {
				if (error instanceof Error && error.message === 'import_already_brought_in')
					throw new ConflictException(accountsRefusal('import_already_brought_in'));
				throw error;
			});
	}

	private log(
		action: string,
		by: string | null,
		id: string,
		metadata: Record<string, unknown>,
		context: TransactionContext,
	) {
		return this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'booksImport',
				entityId: id,
				severity: 'info',
				retentionTier: 'financial_security',
				diffs: [],
				metadata,
				requestId: null,
				ipHash: null,
				createdAt: new Date().toISOString(),
			} as never,
			context,
		);
	}

	async list(): Promise<BooksImport[]> {
		return (await this.store.list()).map((entry) => BooksImport.parse(entry));
	}

	/**
	 * Refused once anything was posted since the import. One brought in after it and undone leaves two entries, its
	 * journal and that turned round, of which nothing stands: a file in two parts is given back the later part first.
	 */
	private async refuseInUse(entry: { vouchersAtImport: number }): Promise<void> {
		const later = (await this.store.list()).filter(
			(other) => other.undoneAt && other.vouchersAtImport > entry.vouchersAtImport,
		);
		if ((await this.voucherCount()) - 2 * later.length > entry.vouchersAtImport + 1)
			throw refuse('import_books_in_use');
	}

	private async kept(id: string): Promise<Kept> {
		const entry = await this.store.get(id);
		if (!entry) throw new NotFoundException(accountsRefusal('import_not_found'));
		if (entry.undoneAt) throw refuse('import_undone');
		return entry;
	}

	/**
	 * Undo the whole import, while nothing new has been posted since. That is judged first and holds until the undo is
	 * saved: an entry takes the turn of its month, so one that came into any month from the books' eve to today meanwhile
	 * has it judged again (`savedUnlessPosted`). The undo takes the turns last, when its long reversal is written, so
	 * nobody who posts an entry waits for that.
	 */
	async undo(id: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<BooksImport> {
		const { startOn } = await this.kept(id);
		const [first, today] = [monthOf(startOn), monthOf(istDay(now))];
		const done = await this.ledger.savedUnlessPosted(
			monthsBetween(first, first > today ? first : today),
			async () => {
				const entry = await this.kept(id);
				await this.refuseInUse(entry);
				const undone = { ...entry, undoneAt: now.toISOString(), undoneBy: principal?.userId ?? null };
				// The reversal, the record and the edit log's line are one transaction. However many ledgers came in, it
				// saves one voucher with as many lines as the opening journal had, which bringing them in saved the same way.
				return async (context) => {
					const date = dayBefore(startOn);
					const idempotencyKey = `booksImportUndo:${id}`;
					await this.ledger.reverse(
						entry.voucherId,
						{ date, reason: 'Import undone', idempotencyKey },
						principal,
					);
					await this.store.save(undone, context);
					await this.log('accounts.import.undo', undone.undoneBy, id, {}, context);
					return undone;
				};
			},
			'last',
		);
		// Its months were taken each time it was judged.
		if (!done) throw refuse('import_books_in_use');
		return BooksImport.parse(done.saved);
	}
}

/** Accounts › Import (I1). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/import')
export class BooksImportController {
	constructor(private readonly imports: BooksImportService) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'booksImports', summary: 'Books brought in so far (I1)' })
	list() {
		return this.imports.list();
	}

	@EveryPlaceOnly('act')
	@Post('check')
	@RouteConfig(IMPORT_ROUTE)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'booksImportCheck',
		summary: 'Read a file and match its ledgers; nothing saved (W2, W3)',
	})
	check(@Body(new ZodValidationPipe(ImportInput)) body: ImportInput) {
		return this.imports.check(body);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RouteConfig(IMPORT_ROUTE)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'booksImportBringIn', summary: 'Bring the books in as one opening journal (W3)' })
	bringIn(
		@Body(new ZodValidationPipe(ImportBringIn)) body: ImportBringIn,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.imports.bringIn(body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/undo')
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'booksImportUndo', summary: 'Undo an import while nothing new is posted (W3)' })
	undo(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.imports.undo(id, principal);
	}
}
