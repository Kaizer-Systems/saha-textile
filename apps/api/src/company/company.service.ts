import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import {
	type AssetFirstMonthChoice,
	type AssetFirstMonthWrite,
	AuditLog,
	type BooksStartState,
	CompanyProfile,
	type CompanyProfileWrite,
	FEATURE_KEYS,
	type FeatureKey,
	type FeatureRow,
	FeatureSwitches,
	type GstRegistration,
	type GstRegistrationWrite,
	type ShopDetails,
	type RegistrationChecks,
	type RegistrationChecksQuery,
	type TurnoverStatus,
	type YearTurnover,
	type YearTurnoverWrite,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	BOOKS_START_NEEDED,
	type BooksFacts,
	type CashRepository,
	COMPANY_KIND_TURN,
	type CompanyRepository,
	FEATURE_NEEDS,
	type GeneralLedgerRepository,
	GST_YEAR_SET,
	type GstReturnRepository,
	type RoleRepository,
	type ShopDetailsRepository,
	type TransactionContext,
	type TransactionManagerPort,
	booksFactsOf,
	booksStartForPosting,
	booksStartMoveProblem,
	booksYearProblem,
	companyDaysChanged,
	eInvoiceDuty,
	entryInForce,
	financialYearOfDay,
	gstYearsBefore,
	istDay,
	kindEffects,
	kindStays,
	companyProblems,
	precedingFinancialYear,
	proposeBooksStart,
	registrationChecks,
	registrationLimitsFrom,
	switchRefusals,
	termsProblems,
	turnoverOf,
	turnoverTotals,
	turnoverYears,
	withFirstMonthChoice,
	withTurnover,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { adminNames } from '../common/admin-names';
import { refuseOlderCopy } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { StartupTasks } from '../infra/cluster/startup-tasks';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	ROLE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { lutFacts, termsFacts } from '../date-rules/records-books';
import { gstLaw } from '../gst/gst-law-entries';
import { accountsRefusal, savedMeanwhile } from '../ledger/accounts-refusal';
import { OpeningStockDays } from '../purchasing/opening-stock-days';
import { booksStartOf } from './books-start';

/** Each reason by its code, with the figures a sentence names (`params`). */
const refuse = (codes: readonly string[], params: Record<string, number> = {}) =>
	new BadRequestException({
		message: String(codes[0]),
		issues: codes.map((code) => ({ path: [code], message: code, code, params })),
	});

const profileChanged = savedMeanwhile('company_profile_changed');

/** A save of Settings › Company that may go through: the profile, and its write, part of the step that is running. */
export interface CompanyToSave {
	readonly profile: CompanyProfile;
	readonly save: () => Promise<void>;
}

/** The kind of business as the books read it (`AccountsTemplatesService.kind`): a proprietorship until one is saved. */
const kindOf = (profile: CompanyProfile | null): CompanyProfile['kind'] => profile?.kind ?? 'proprietorship';
const kindLocked = () => new ConflictException(accountsRefusal('kind_locked_books_exist'));

/**
 * Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2; owner-approved
 * 2026-11-23). Reading needs Settings access; saving needs company.edit. Until a profile is saved,
 * the page starts from Shop details (legal and trade name, GSTIN), so nothing is typed twice.
 */
@Injectable()
export class CompanyService implements OnModuleInit {
	private readonly logger = new Logger(CompanyService.name);

	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly repository: CompanyRepository,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'booksSetUp' | 'ruleSetEntries' | 'installedRuleSet'
		>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		/** DT-03: where the books start (the earliest posted document, the opening balances' day). */
		@Optional()
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'postedDays'> | null = null,
		/** DT-03: only the super admin moves the books start earlier (the system Administrator role). */
		@Optional() @Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'> | null = null,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/** The date rules: the day a choice of the company starts to count. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The returns marked filed: no terms start inside their months. */
		@Inject(GST_RETURN_REPOSITORY)
		private readonly gstReturns: Pick<GstReturnRepository, 'list'> | null = null,
		/** The day opening stock stands on follows the books' start. */
		@Inject(OpeningStockDays)
		private readonly openingStock: Pick<OpeningStockDays, 'refuseMove' | 'moveWith'> | null = null,
		/**
		 * A save of another kind takes the kind's turn, and each change of the company is one step with its line in the edit
		 * log. The app always wires both; a unit test built by hand has nobody beside it.
		 */
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'> | null = null,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
		/** Who confirmed a year's turnover, by name. */
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
	) {}

	private step(write: (context?: TransactionContext) => Promise<void>): Promise<void> {
		return this.transactions ? this.transactions.withTransaction(write) : write();
	}

	/** DT-03 runs at every start in every copy: the save is version-checked, so a second copy changes nothing. */
	onModuleInit(): void {
		this.startup?.register({
			name: 'company-books-start',
			safeTwice: 'versioned',
			run: () => this.settleBooksStartAtStart(),
		});
	}

	/**
	 * DT-03 release step (owner-approved 12 Dec 2026, second pass): a company with a profile but no books start gets the
	 * day proposed from its books set at once, logged and unconfirmed; the worklist asks the owner to confirm it. Runs at
	 * every start and changes nothing once a day is set.
	 */
	async settleBooksStartAtStart(): Promise<void> {
		try {
			await this.settleBooksStart();
		} catch (error) {
			this.logger.error(`books start not settled: ${(error as Error).message}`);
		}
	}

	/** Whether a person holds the system Administrator role (memory: super admin is that role, never a coarse role). */
	async isSuperAdmin(userId: string | null): Promise<boolean> {
		return this.access ? this.access.isAdministrator(userId) : false;
	}

	/** DT-03: the earliest posted document (opening balances apart) and the opening balances' day (core's one rule). */
	private async booksFacts(): Promise<BooksFacts> {
		return booksFactsOf((await this.books?.postedDays()) ?? []);
	}

	/** DT-03: the books start as it stands, beside the day the books give (`booksStartOf`). */
	booksStart(): Promise<BooksStartState> {
		return booksStartOf(this.repository, this.books);
	}

	/** Sets a day nobody confirmed yet, logged as the system's or as the import's; another instance setting it first wins. */
	private async setBooksStart(profile: CompanyProfile, day: string, actorId: string | null = null): Promise<string> {
		const next = CompanyProfile.parse({ ...profile, booksStartOn: day, updatedAt: new Date().toISOString() });
		try {
			await this.step(async (context) => {
				await this.repository.saveProfile(next, profile.updatedAt, context);
				await this.logChanges(
					'company.books_start.set',
					'companyProfile',
					'profile',
					profile,
					next,
					actorId,
					context,
				);
			});
		} catch {
			const theirs = await this.repository.getProfile();
			if (theirs?.booksStartOn) return theirs.booksStartOn;
			throw new ConflictException(accountsRefusal('company_profile_changed'));
		}
		return day;
	}

	/** DT-03 release step: sets the proposed day on a saved profile that has none (nothing when the books are empty). */
	async settleBooksStart(): Promise<string | null> {
		const profile = await this.repository.getProfile();
		if (!profile || profile.booksStartOn) return profile?.booksStartOn ?? null;
		const { proposed } = proposeBooksStart(await this.booksFacts());
		return proposed ? this.setBooksStart(profile, proposed) : null;
	}

	/**
	 * DT-03: the books start a posting of `day` reads — never empty, and nothing is ever refused for want of it. The day
	 * set; else the one proposed from the books, set at once for the owner to confirm; else (the very first posting) the
	 * first day of the posting's month. Before Settings › Company is first saved the day is worked out, not stored.
	 */
	async booksStartFor(day: string): Promise<string> {
		const profile = await this.repository.getProfile();
		if (profile?.booksStartOn) return profile.booksStartOn;
		const start = booksStartForPosting(null, await this.booksFacts(), day);
		return profile ? this.setBooksStart(profile, start) : start;
	}

	/**
	 * Bringing the books in from another program says the day they start. With no day set it is set from there, before
	 * the opening balances post, and waits for its confirmation like any day not typed on Settings › Company; the same
	 * day stands; another day is refused, naming the one set (two starts would leave the opening balances in the middle
	 * of the books). Before Settings › Company is first saved nothing is stored: the books themselves give the day.
	 */
	async startBooksFor(day: string, actorId: string | null): Promise<void> {
		const profile = await this.repository.getProfile();
		const set = profile?.booksStartOn ?? null;
		if (set && set !== day)
			throw new ConflictException(accountsRefusal('import_start_differs', { startsOn: set, typed: day }));
		if (!profile || set) return;
		const facts = await this.booksFacts();
		const problem = booksStartMoveProblem({ current: null, next: day, superAdmin: false, ...facts });
		if (problem) {
			// With no day set, only a day the books already hold stops this one: the first entry's, or the opening's.
			const first = (facts.earliestEntryOn ?? facts.openingBalancesOn) as string;
			throw new ConflictException(accountsRefusal('books_start_after_first_entry', { typed: day, first }));
		}
		const kept = await this.setBooksStart(profile, day, actorId);
		if (kept !== day)
			throw new ConflictException(accountsRefusal('import_start_differs', { startsOn: kept, typed: day }));
	}

	/**
	 * DT-03: a person confirms the books start day (the proposed one or another). Never after the earliest posted document;
	 * only the super admin moves a set day earlier.
	 */
	async confirmBooksStart(
		day: string,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
	): Promise<BooksStartState> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const before = await this.repository.getProfile();
		if (!before) throw new ConflictException(accountsRefusal('company_profile_needed'));
		const now = new Date();
		await this.refuseMove(before.booksStartOn, day, actorId);
		await this.checkBooksStart(day, before.booksStartOn, 'booksStartOn', now);
		const at = now.toISOString();
		const next = CompanyProfile.parse({
			...before,
			booksStartOn: day,
			booksStartConfirmedAt: at,
			booksStartConfirmedBy: actorId,
			updatedAt: at,
			updatedBy: actorId,
		});
		await this.saveWithStart('company.books_start.confirm', before, next, expectedUpdatedAt, actorId);
		return this.booksStart();
	}

	/** DT-03: refuses a books start day the books cannot take, naming the day that stops it. */
	private async refuseMove(current: string | null, next: string, actorId: string | null): Promise<void> {
		const facts = await this.booksFacts();
		const superAdmin = await this.isSuperAdmin(actorId);
		const problem = booksStartMoveProblem({ current, next, superAdmin, ...facts });
		if (problem) {
			const first = facts.earliestEntryOn ?? facts.openingBalancesOn;
			throw new ConflictException(accountsRefusal(problem, first ? { first } : undefined));
		}
		await this.openingStock?.refuseMove(current, next);
	}

	/**
	 * Saves a profile, and with a books start that moves also the day opening stock stands on, in the same transaction
	 * with the change's line in the edit log. A first start moves nothing: no load is posted before there is one. Another
	 * kind is saved in its turn, where the books are asked for once more: they may have been set up since. Called in a
	 * step, all of it is part of that one.
	 */
	private async saveWithStart(
		action: string,
		before: CompanyProfile | null,
		next: CompanyProfile,
		expectedUpdatedAt: string | null,
		actorId: string | null,
	): Promise<void> {
		const current = before?.booksStartOn;
		const start = next.booksStartOn;
		const otherKind = kindOf(before) !== next.kind;
		const write = async (context?: TransactionContext) => {
			if (otherKind && context) {
				await this.turns?.takeTurns([COMPANY_KIND_TURN], null, context);
				if (await this.templates.booksSetUp(context)) throw kindLocked();
			}
			await this.saveProfileWithLine(action, before, next, expectedUpdatedAt, actorId, context);
		};
		if (this.openingStock && current && start && start !== current)
			return this.openingStock.moveWith({ from: current, to: start }, write);
		return this.step(write);
	}

	/** The profile and its line in the edit log in one step: the caller's, or one of its own. */
	private saveProfileWithLine(
		action: string,
		before: CompanyProfile | null,
		next: CompanyProfile,
		expectedUpdatedAt: string | null,
		actorId: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const write = async (step?: TransactionContext) => {
			await this.repository.saveProfile(next, expectedUpdatedAt, step).catch(profileChanged);
			await this.logChanges(action, 'companyProfile', 'profile', before, next, actorId, step);
		};
		return context ? write(context) : this.step(write);
	}

	/** The books start among the days it may be; `path` is what the route calls it. */
	private checkBooksStart(day: string, saved: string | null, path: string, now: Date) {
		return checkDay(this.dates, 'company.booksStartOn', day, undefined, { saved, path, now });
	}

	/** MC-01: a year's confirmed turnover for the whole PAN, or null while it is not confirmed. */
	async turnoverFor(financialYear: string): Promise<YearTurnover | null> {
		const profile = await this.repository.getProfile();
		return profile ? turnoverOf(profile, financialYear) : null;
	}

	/**
	 * MC-01: the year a day's TDS duty reads (the one before the day's year) and every year confirmed so far; SA-02: with
	 * the rows Settings › Company shows, each with who confirmed it, and what the years say about e-invoices that day.
	 */
	async turnoverStatus(day: string): Promise<TurnoverStatus> {
		const profile = await this.repository.getProfile();
		const startMonth = yearStartMonthOf(profile);
		const financialYear = precedingFinancialYear(day, startMonth);
		const years = profile?.yearTurnovers ?? [];
		const shown = turnoverYears(profile ?? { booksStartOn: null }, day, startMonth);
		const law = await gstLaw(this.templates);
		// The same reading the order page's e-invoices go by (`EDocsService.eInvoiceDuty`).
		const { applies, limitINR, since, missingYears } = eInvoiceDuty({
			day,
			turnovers: turnoverTotals(profile),
			limits: await this.templates.ruleSetEntries('RS-LIMITS'),
			law,
		});
		const names = await adminNames(
			this.admins,
			years.map((record) => record.confirmedBy),
		);
		return {
			financialYear,
			record: profile ? turnoverOf(profile, financialYear) : null,
			years,
			readIn: financialYearOfDay(day, startMonth).label,
			rows: shown.map((year) => {
				const record = turnoverOf({ yearTurnovers: years }, year);
				return {
					financialYear: year,
					record,
					confirmedByName: (record?.confirmedBy && names.get(record.confirmedBy)) || null,
				};
			}),
			earlier: gstYearsBefore(law, day)
				.filter((year) => year < (shown.at(-1) as string))
				.reverse(),
			eInvoice: limitINR === null || since === null ? null : { needed: applies, limitINR, since, missingYears },
			updatedAt: profile?.updatedAt ?? null,
		};
	}

	/**
	 * The policy for an asset's first month of use, for the assets put to use from a day on, never one already past:
	 * those put to use then were charged by the policy of their day, whoever asks. A choice of the same day is replaced;
	 * the change is in the History.
	 */
	async saveAssetFirstMonth(
		write: AssetFirstMonthWrite,
		actorId: string | null,
		canEdit: boolean,
		now = new Date(),
	): Promise<AssetFirstMonthChoice[]> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const before = await this.repository.getProfile();
		if (!before) throw new ConflictException(accountsRefusal('company_profile_needed'));
		await checkDay(this.dates, 'assetFirstMonth.from', write.from, undefined, { now, path: 'from' });
		const at = now.toISOString();
		const choices = withFirstMonthChoice(before.assetFirstMonth, {
			from: write.from,
			basis: write.basis,
			by: actorId,
			at,
		});
		const next = CompanyProfile.parse({ ...before, assetFirstMonth: choices, updatedAt: at, updatedBy: actorId });
		await this.saveProfileWithLine('company.asset_first_month', before, next, write.expectedUpdatedAt, actorId);
		return choices;
	}

	/**
	 * MC-01: the owner or the CA confirms the turnover of a year that is over, one before the books included (a later
	 * confirmation of the same year replaces it).
	 */
	async confirmTurnover(
		write: YearTurnoverWrite,
		actorId: string | null,
		canEdit: boolean,
		now = new Date(),
	): Promise<YearTurnover[]> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const before = await this.repository.getProfile();
		if (!before) throw new ConflictException(accountsRefusal('company_profile_needed'));
		await checkDay(this.dates, 'yearTurnover.financialYear', write.financialYear, undefined, {
			now,
			path: 'financialYear',
		});
		const at = now.toISOString();
		const record: YearTurnover = {
			financialYear: write.financialYear,
			businessINR: write.businessINR,
			professionINR: write.professionINR,
			confirmedAt: at,
			confirmedBy: actorId,
			note: write.note,
		};
		const years = withTurnover(before, record);
		const next = CompanyProfile.parse({ ...before, yearTurnovers: years, updatedAt: at, updatedBy: actorId });
		await this.saveProfileWithLine('company.turnover.confirm', before, next, write.expectedUpdatedAt, actorId);
		return years;
	}

	async profile(): Promise<CompanyProfile> {
		const saved = await this.repository.getProfile();
		if (saved) return saved;
		const shop: ShopDetails | null = await this.shop.get();
		return CompanyProfile.parse({
			legalName: shop?.legalName ?? '',
			tradeName: shop?.tradeName ?? '',
			pan: shop?.gstin ? shop.gstin.slice(2, 12) : null,
		});
	}

	/**
	 * Saves Settings › Company. The books start day is never emptied (DT-03): left out, the stored day stays, or the day
	 * proposed from the books is set; with neither (a company being set up, nothing posted) the save asks for it. A
	 * changed day follows the books-start rules and counts as confirmed by the person.
	 * Who confirmed it and the yearly turnovers are kept from the stored profile (they have their own steps).
	 */
	async saveProfile(
		write: CompanyProfileWrite,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
	): Promise<CompanyProfile> {
		const { profile, save } = await this.profileToSave(write, actorId, canEdit, expectedUpdatedAt);
		await save();
		return profile;
	}

	/** `saveProfile` up to its write: everything it may be refused for but another save meanwhile, which the write finds. */
	async profileToSave(
		write: CompanyProfileWrite,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
	): Promise<CompanyToSave> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const before = await this.repository.getProfile();
		const now = new Date();
		const at = now.toISOString();
		const kept = before?.booksStartOn ?? null;
		const day = write.booksStartOn ?? kept ?? proposeBooksStart(await this.booksFacts()).proposed;
		const changed = !!write.booksStartOn && write.booksStartOn !== kept;
		if (changed) {
			await this.refuseMove(kept, write.booksStartOn as string, actorId);
			await this.checkBooksStart(write.booksStartOn as string, kept, 'profile.booksStartOn', now);
		}
		const next = CompanyProfile.parse({
			...write,
			booksStartOn: day,
			booksStartConfirmedAt: changed ? at : before?.booksStartConfirmedAt,
			booksStartConfirmedBy: changed ? actorId : before?.booksStartConfirmedBy,
			yearTurnovers: before?.yearTurnovers,
			assetFirstMonth: before?.assetFirstMonth,
			revision: write.revision + 1,
			updatedAt: at,
			updatedBy: actorId,
		});
		// A business never becomes another kind once it has its books: the new company starts in a new system.
		if (
			kindOf(before) !== next.kind &&
			kindStays({
				saved: !!before,
				booksSetUp: await this.templates.booksSetUp(),
				...(await this.booksFacts()),
			})
		)
			throw kindLocked();
		// A company's books year is the law's (Companies Act s.2(41)): the month from RS-YEARS, the rule from kind effects.
		const years = await this.templates.ruleSetEntries('RS-YEARS');
		const lawMonth =
			entryInForce(years, 'company_books_year_start', istDay(at), { kind: next.kind })?.month ?? null;
		const yearProblem = booksYearProblem(
			kindEffects(next.kind).booksYearFixedByLaw,
			next.financialYearStartMonth,
			lawMonth,
		);
		const problems = [
			...companyProblems(next),
			...(yearProblem ? [yearProblem] : []),
			...(day ? [] : [BOOKS_START_NEEDED]),
		];
		if (problems.length) throw refuse(problems);
		for (const { field, value, ...how } of companyDaysChanged(before, next))
			await checkDay(this.dates, field, value, undefined, { now, ...how });
		// F1: the company's own record keeps an edit log, as the books do (8 years).
		const save = () => this.saveWithStart('company.profile.save', before, next, expectedUpdatedAt, actorId);
		return { profile: next, save };
	}

	registrations(): Promise<GstRegistration[]> {
		return this.repository.listRegistrations();
	}

	/**
	 * SA-18: what a turnover sets for a GSTIN of a State on a day, by the limits the company has installed, each with its
	 * limit: what the registration form shows and saves. The save checks it again with the same limits.
	 */
	async registrationChecks({ turnover, state = '', day }: RegistrationChecksQuery): Promise<RegistrationChecks> {
		const set = await this.templates.installedRuleSet('RS-LIMITS');
		const installed = set?.entries ?? [];
		const { hsnDigits, ...limits } = registrationChecks(turnover, state, day, registrationLimitsFrom(installed));
		const keys = new Set(installed.map((entry) => entry.key));
		return {
			day,
			set: set && { code: set.code, version: set.version },
			someNewer: !!set && Object.values(limits).some((check) => check.limitINR !== null && !keys.has(check.key)),
			...limits,
			hsnDigits,
		};
	}

	async saveRegistration(
		id: string | null,
		write: GstRegistrationWrite,
		canEdit: boolean,
		newId: () => string,
		actorId: string | null = null,
		/** The `updatedAt` of the registration the form was filled from; one that is added has none. */
		expectedUpdatedAt: string | null = null,
	): Promise<GstRegistration> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const stateCode = write.gstin.slice(0, 2);
		// Owner lock: the turnover limits come from the company's installed limits rule set (RS-LIMITS).
		const limits = registrationLimitsFrom(await this.templates.ruleSetEntries('RS-LIMITS'));
		const problems = termsProblems(write.terms, stateCode, limits);
		if (problems.length) {
			const { quarterly } = registrationChecks(
				write.terms.lastYearTurnoverINR,
				stateCode,
				write.terms.from,
				limits,
			);
			throw refuse(problems, quarterly.limitINR === null ? {} : { limitINR: quarterly.limitINR });
		}
		const at = new Date();
		const now = at.toISOString();
		const existing = id
			? await this.repository.getRegistration(id)
			: await this.repository.findRegistrationByGstin(write.gstin);
		if (id && !existing) throw new NotFoundException(accountsRefusal('gst_registration_not_found'));
		if (!id && existing) throw new BadRequestException(accountsRefusal('gstin_already_registered'));
		// It is written only over the registration read here, so an older form is refused also when both save at once.
		refuseOlderCopy(expectedUpdatedAt, existing?.updatedAt ?? null);
		// The same terms sent again, with a new trade name or LUT, start nothing.
		const same = existing?.terms.find((terms) => terms.from === write.terms.from);
		if (!isDeepStrictEqual(same, write.terms))
			await checkDay(this.dates, 'gstRegistration.from', write.terms.from, undefined, {
				now: at,
				path: 'terms.from',
				record: termsFacts((await this.gstReturns?.list()) ?? [], existing?.id),
			});
		if (write.lut)
			await checkDay(this.dates, 'gstRegistration.lutValidTill', write.lut.validTill, undefined, {
				now: at,
				path: 'lut.validTill',
				saved: existing?.lut?.validTill,
				record: lutFacts(await this.templates.ruleSetEntries(GST_YEAR_SET), istDay(at)),
			});
		const terms = existing
			? [write.terms, ...existing.terms.filter((terms) => terms.from !== write.terms.from)]
			: [write.terms];
		const next: GstRegistration = {
			id: existing?.id ?? newId(),
			gstin: write.gstin,
			stateCode,
			legalName: write.legalName,
			tradeName: write.tradeName,
			terms: terms.sort((a, b) => (a.from < b.from ? 1 : -1)),
			active: write.active,
			// Decision 7: the LUT is sent only while export is on; left out, the registration keeps the one it has.
			...(write.lut !== undefined
				? { lut: write.lut }
				: existing?.lut !== undefined
					? { lut: existing.lut }
					: {}),
			// Audit V-01: recorded from the GST returns, never from this form; the registration keeps it.
			...(existing?.openingCredit ? { openingCredit: existing.openingCredit } : {}),
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		await this.step(async (context) => {
			await this.repository
				.saveRegistration(next, existing?.updatedAt ?? null, context)
				.catch(savedMeanwhile('gst_registration_changed'));
			await this.logChanges(
				'company.registration.save',
				'gstRegistration',
				next.id,
				existing,
				next,
				actorId,
				context,
			);
		});
		return next;
	}

	/** F1: one edit log row for a save that changed anything, each changed field with before and after. */
	private async logChanges<T extends object>(
		action: string,
		entityType: string,
		entityId: string,
		before: T | null,
		after: T,
		actorId: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const skip = new Set(['revision', 'updatedAt', 'updatedBy', 'createdAt']);
		const was = (before ?? {}) as Record<string, unknown>;
		const now = after as Record<string, unknown>;
		const diffs = [...new Set([...Object.keys(was), ...Object.keys(now)])]
			.filter((field) => !skip.has(field) && JSON.stringify(was[field]) !== JSON.stringify(now[field]))
			.map((field) => ({ field, before: was[field], after: now[field] }));
		if (!diffs.length) return;
		await this.audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				actorUserId: actorId,
				audience: 'admin',
				action,
				entityType,
				entityId,
				retentionTier: 'books',
				diffs,
				createdAt: new Date().toISOString(),
			}),
			context,
		);
	}

	/** Each switch with how many records use it; counts come from the areas as they are built. */
	async features(
		inUse: Partial<Record<FeatureKey, number>> = {},
	): Promise<{ rows: FeatureRow[]; updatedAt: string | null }> {
		const saved = (await this.repository.getFeatures()) ?? FeatureSwitches.parse({});
		return {
			rows: FEATURE_KEYS.map((key) => ({
				key,
				on: saved.on[key] ?? false,
				inUse: inUse[key] ?? 0,
				needs: [...(FEATURE_NEEDS[key] ?? [])],
			})),
			updatedAt: saved.updatedAt,
		};
	}

	async saveFeatures(
		next: Partial<Record<FeatureKey, boolean>>,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
		inUse: Partial<Record<FeatureKey, number>> = {},
	): Promise<FeatureSwitches> {
		if (!canEdit) throw new ForbiddenException(accountsRefusal('company_edit_needed'));
		const saved = (await this.repository.getFeatures()) ?? FeatureSwitches.parse({});
		const refusals = switchRefusals(next, saved.on, inUse);
		if (refusals.length)
			throw refuse(
				refusals.map((refusal) =>
					refusal.reason === 'needs'
						? `feature_needs:${refusal.key}:${refusal.needs}`
						: `feature_in_use:${refusal.key}`,
				),
			);
		const features = FeatureSwitches.parse({
			on: { ...saved.on, ...next },
			revision: saved.revision + 1,
			updatedAt: new Date().toISOString(),
			updatedBy: actorId,
		});
		// The switch's edit log (wallet brief W24): who turned what from what to what, kept with the books.
		const was = (key: FeatureKey) => saved.on[key] ?? false;
		const now = (key: FeatureKey) => features.on[key] ?? false;
		const diffs = FEATURE_KEYS.filter((key) => was(key) !== now(key)).map((key) => ({
			field: key,
			before: was(key),
			after: now(key),
		}));
		await this.step(async (context) => {
			await this.repository
				.saveFeatures(features, expectedUpdatedAt, context)
				.catch(savedMeanwhile('features_changed'));
			if (diffs.length)
				await this.audit.append(
					AuditLog.parse({
						id: `aud_${randomUUID()}`,
						actorUserId: actorId,
						audience: 'admin',
						action: 'company.features.save',
						entityType: 'featureSwitches',
						entityId: 'features',
						retentionTier: 'books',
						diffs,
						createdAt: features.updatedAt,
					}),
					context,
				);
		});
		return features;
	}
}
