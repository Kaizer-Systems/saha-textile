import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Optional,
} from '@nestjs/common';
import {
	DocumentNumberingSettings,
	NumberedDocumentType,
	OrderSettings,
	type DocumentNumberingRow,
	type DocumentNumberingView,
	type DocumentNumberingWrite,
	type GstRegistration,
	type NumberFormatProblem,
	type NumberSeriesStanding,
	type NumberingGoLiveConfirm,
	type OpeningNumber,
	type OpeningNumberSaved,
	type OpeningNumberWrite,
	type OrderSettingsView,
	type OrderSettingsWrite,
	type SeriesFormatPreview,
	type SeriesFormatPreviewResult,
} from '@saha-textile/contracts';
import {
	COMPANY_NUMBER_SCOPE,
	istDay,
	numberingExamples,
	openingNumberProblem,
	orderFormatProblems,
	orderSeriesKey,
	orderYearOf,
	prefixProblem,
	renderSeriesNumber,
	seriesFormatProblems,
	seriesKey,
	seriesScope,
	isGstDocument,
	seriesScopeKind,
	seriesYearOf,
	seriesYearsOpen,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type NumberAllocatorPort,
	type NumberingYears,
	type OrderSettingsRepository,
	type PaperBookRepository,
	type RoleRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { codedRefusal } from '../common/coded-refusal';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	NUMBER_ALLOCATOR,
	ORDER_SETTINGS_REPOSITORY,
	PAPER_BOOK_REPOSITORY,
	ROLE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentNumbersService } from './document-numbers.service';
import { auditOrdersChange, refuseStale } from './orders-audit';

/**
 * Settings › Orders (named order settings) and document numbers (`DEC-NUMBERING`; table accepted
 * 2026-11-20 except the order row, which stays a setting). A series that has issued a number is
 * locked; GST formats must fit 16 characters; every series stays unique once separators go; a count that restarts
 * each year carries the year (GL-3); a running order number never starts at or below one already printed (B-24).
 * Opening numbers (go-live in the middle of a year) are set here, once, by the Administrator role, which alone also
 * changes a number format and answers the go-live question (Settings › Document numbering, N6).
 */
@Injectable()
export class OrderSettingsService {
	constructor(
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		@Inject(NUMBER_ALLOCATOR)
		private readonly allocator: Pick<
			NumberAllocatorPort,
			'peek' | 'highestRunningNumber' | 'setOpeningNumber' | 'openingNumbers' | 'stands'
		>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'years'>,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional() @Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'> | null = null,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/** N6: the names of the people who set an opening number or answered the go-live question. */
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		/**
		 * Each paper invoice book is a series of its own, so no other series and no order number may take its prefix.
		 * Always wired: a missing provider stops the start.
		 */
		@Inject(PAPER_BOOK_REPOSITORY)
		private readonly paperBooks: Pick<PaperBookRepository, 'list'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	private async paperPrefixes(): Promise<string[]> {
		return ((await this.paperBooks?.list()) ?? []).map((book) => book.prefix);
	}

	/** The saved settings, and the names of any that cannot be read (shown at their starting value, used nowhere). */
	async getSettings(): Promise<OrderSettingsView> {
		const { settings, unreadable } = await this.settings.read();
		return { ...settings, unreadable };
	}

	/** A super admin holds the active Administrator role (never the coarse session role). */
	private async superAdmin(userId: string | null): Promise<boolean> {
		return this.access ? this.access.isAdministrator(userId) : false;
	}

	/**
	 * Only a super admin changes the PayPal cancellation charge (owner, 28 Nov), so only a super admin saves over one that
	 * cannot be read. Saving puts right whatever could not be read; the log of changes names it.
	 */
	async saveSettings(input: OrderSettingsWrite, actor: string | null): Promise<OrderSettings> {
		const { settings: current, unreadable } = await this.settings.read();
		const chargeChanges =
			unreadable.includes('paypalCancelChargePercent') ||
			input.paypalCancelChargePercent !== current.paypalCancelChargePercent;
		if (chargeChanges && !(await this.superAdmin(actor)))
			throw new ForbiddenException(
				codedRefusal(
					'paypal_cancel_charge_super_admin_only',
					'Only the Administrator role changes the PayPal cancellation charge',
					'paypalCancelChargePercent',
				),
			);
		const next = OrderSettings.parse({ ...input, updatedAt: new Date().toISOString(), updatedBy: actor });
		return this.saved(
			() => this.settings.save(next, input.revision),
			'Someone else changed the order settings first',
			actor,
			'orders.settings',
			() => ({ ...input, ...(unreadable.length ? { putRight: unreadable } : {}) }),
		);
	}

	/** Settings saved over the revision they were read at, with the save's line in the edit log: one step. */
	private saved<T>(
		save: () => Promise<T>,
		changedFirst: string,
		actor: string | null,
		action: string,
		metadata: (saved: T) => Record<string, unknown>,
	): Promise<T> {
		return refuseStale(
			() =>
				this.transactions.withTransaction(async (context) => {
					const kept = await save();
					await auditOrdersChange(this.audit, actor, action, 'settings', null, metadata(kept), context);
					return kept;
				}),
			changedFirst,
		);
	}

	/** Settings › Document numbering: every series with its format, where it stands and its opening numbers. */
	async getNumbering(actor: string | null = null): Promise<DocumentNumberingView> {
		return this.view(await this.numbering.get(), await this.numbers.years(), actor);
	}

	/** The names of some people, by id (a login's display name, else its email or username). */
	private async names(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
		const names = new Map<string, string>();
		for (const id of new Set(ids.filter((value): value is string => !!value))) {
			const user = await this.admins?.findById(id).catch(() => null);
			const name = user?.displayName || user?.email || user?.username;
			if (name) names.set(id, name);
		}
		return names;
	}

	/**
	 * Where every series stands: per GST registration for a series registrations count, and for each year an opening
	 * number may be set for (last year, this year and next year as the series names them; one row for a count that
	 * never restarts). The next number is the allocator's own answer, never worked out here.
	 */
	private async standings(
		settings: DocumentNumberingSettings,
		years: NumberingYears,
		registrations: readonly GstRegistration[],
	): Promise<NumberSeriesStanding[]> {
		const today = istDay(new Date());
		const booksYear = orderYearOf(today, years);
		const wanted = NumberedDocumentType.options.flatMap((type) => {
			const format = settings.series[type];
			// A registration series of a company with no GST registration counts for the company (`seriesScope`).
			const scopes: Array<string | null> =
				seriesScopeKind(type) === 'gstRegistration' && registrations.length
					? registrations.map((registration) => registration.id)
					: [null];
			const thisYear = seriesYearOf(type, today, years);
			return scopes.flatMap((gstRegistrationId) =>
				seriesYearsOpen(type, format, today, years).map((year) => ({
					type,
					format,
					gstRegistrationId,
					year,
					current: year === 'all' || year === thisYear,
					// A count that never restarts still prints the year it is issued in, when its format carries one.
					printedYear: year === 'all' ? (thisYear ?? booksYear) : year,
				})),
			);
		});
		const stands = await this.allocator.stands(
			wanted.map((row) =>
				seriesKey(row.type, row.format, seriesScope(row.type, row.gstRegistrationId), row.year),
			),
		);
		const names = await this.names(stands.map((stand) => stand.opening?.setBy ?? null));
		return wanted.map((row, index) => {
			// `stands` answers in the order asked, one for each key.
			const stand = stands[index] as (typeof stands)[number];
			return {
				type: row.type,
				gstRegistrationId: row.gstRegistrationId,
				year: row.year,
				current: row.current,
				lastNumber: stand.last?.number ?? null,
				lastIssuedAt: stand.last?.issuedAt ?? null,
				nextNumber: renderSeriesNumber(row.format, row.printedYear, stand.nextCount),
				opening: stand.opening
					? { ...stand.opening, setByName: names.get(stand.opening.setBy ?? '') ?? null }
					: null,
				started: stand.last !== null,
			};
		});
	}

	private async view(
		settings: DocumentNumberingSettings,
		years: NumberingYears,
		actor: string | null,
	): Promise<DocumentNumberingView> {
		const registrations = await this.company.listRegistrations();
		const confirmed = settings.openingConfirmed;
		const byName = confirmed ? ((await this.names([confirmed.by])).get(confirmed.by ?? '') ?? null) : null;
		return {
			settings,
			rows: this.rows(settings, years),
			openingNumbers: await this.allocator.openingNumbers(),
			standings: await this.standings(settings, years, registrations),
			registrations: registrations.map(({ id, gstin, stateCode }) => ({ id, gstin, stateCode })),
			administrator: await this.superAdmin(actor),
			openingConfirmed: confirmed ? { ...confirmed, byName } : null,
		};
	}

	/** Only the Administrator role changes a number format, sets an opening number or answers the go-live question. */
	private async administratorOnly(actor: string | null, code: string, words: string): Promise<void> {
		if (!(await this.superAdmin(actor))) throw new ForbiddenException(codedRefusal(code, words));
	}

	async saveNumbering(input: DocumentNumberingWrite, actor: string | null): Promise<DocumentNumberingView> {
		await this.administratorOnly(
			actor,
			'numbering_super_admin_only',
			'Only the Administrator role changes a document number format',
		);
		const current = await this.numbering.get();
		const next = DocumentNumberingSettings.parse({
			...current,
			...input,
			lockedTypes: current.lockedTypes,
			// The go-live answer is given by its own step, never by a save of the formats.
			openingConfirmed: current.openingConfirmed,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		const years = await this.numbers.years();
		const paper = await this.paperPrefixes();
		const issues = NumberedDocumentType.options.flatMap((type) =>
			seriesFormatProblems(type, next.series[type], next, current.series[type], paper).map((problem) => ({
				path: `series.${type}`,
				message: problem,
				code: problem,
			})),
		);
		for (const problem of await this.orderProblems(next, years, paper))
			issues.push({ path: 'order', message: problem, code: problem });
		if (issues.length) throw new BadRequestException({ message: 'Validation failed', issues });
		const saved = await this.saved(
			() => this.numbering.save(next, input.revision),
			'Someone else changed the number formats first',
			actor,
			'orders.numbering',
			({ order, series }) => ({
				order,
				orderBefore: current.order,
				// Every series whose format changed, with what it was and what it is now.
				series: Object.fromEntries(
					NumberedDocumentType.options
						.filter((type) => JSON.stringify(current.series[type]) !== JSON.stringify(series[type]))
						.map((type) => [type, { before: current.series[type], after: series[type] }]),
				),
			}),
		);
		return this.view(saved, years, actor);
	}

	/**
	 * A format as it is being typed on Settings › Document numbering: the first number it would print this year, and
	 * the reasons the save would refuse it (`seriesFormatProblems`, the same check). The screen shows its live example
	 * and its refusals from this answer, so it keeps no copy of the rules. Saves nothing.
	 */
	async previewSeries(input: SeriesFormatPreview): Promise<SeriesFormatPreviewResult> {
		const settings = await this.numbering.get();
		const years = await this.numbers.years();
		const today = istDay(new Date());
		const year = seriesYearOf(input.type, today, years) ?? orderYearOf(today, years);
		const next = { ...settings, series: { ...settings.series, [input.type]: input.format } };
		return {
			example: renderSeriesNumber(input.format, year, 1),
			problems: seriesFormatProblems(
				input.type,
				input.format,
				next,
				settings.series[input.type],
				await this.paperPrefixes(),
			),
		};
	}

	/**
	 * Go-live (N6): the Administrator's answer that the opening numbers are as they should be: every series starts at
	 * 1, or the opening numbers saved are the last numbers the earlier system issued (refused while none is saved).
	 * Saved over the revision the Administrator read, so two answers at once, or a double click, save one: the second
	 * is told the settings changed. The worklist's "Setup to finish" row goes once it is answered.
	 */
	async confirmOpening(input: NumberingGoLiveConfirm, actor: string | null): Promise<DocumentNumberingView> {
		await this.administratorOnly(
			actor,
			'opening_number_super_admin_only',
			'Only the Administrator role confirms the opening numbers',
		);
		const current = await this.numbering.get();
		if (input.answer === 'opening_numbers' && !(await this.allocator.openingNumbers()).length) {
			throw new BadRequestException(
				codedRefusal('opening_numbers_none_saved', 'No opening number is saved yet', 'answer'),
			);
		}
		const openingConfirmed = { answer: input.answer, by: actor, at: new Date().toISOString() };
		const saved = await this.saved(
			() =>
				this.numbering.save(DocumentNumberingSettings.parse({ ...current, openingConfirmed }), input.revision),
			'Someone else changed the number formats first',
			actor,
			'orders.numbering.confirmed',
			() => openingConfirmed,
		);
		return this.view(saved, await this.numbers.years(), actor);
	}

	/**
	 * B-24: a running order number's first number under the format being saved, checked against the highest number the
	 * register holds after the same prefix. Other order formats have nothing to move back.
	 */
	private async orderProblems(
		next: DocumentNumberingSettings,
		years: NumberingYears,
		paperPrefixes: readonly string[],
	): Promise<NumberFormatProblem[]> {
		const clash = prefixProblem(next.order.prefix, paperPrefixes);
		if (clash) return [clash];
		const key = orderSeriesKey(next.order, orderYearOf(istDay(new Date()), years));
		if (!key || next.order.kind !== 'runningNumber') return [];
		return orderFormatProblems(
			next.order,
			await this.allocator.peek(key),
			await this.allocator.highestRunningNumber('order', COMPANY_NUMBER_SCOPE, next.order.prefix),
		);
	}

	/**
	 * Go-live in the middle of a year (GL-3, numbering review of 23 Dec 2026): the last number another system issued in
	 * a series, for the company or one GST registration, in one year; ours is the next. Set once, by the Administrator
	 * role, and refused once the series has issued a number in that year; a series with none starts at 1 and nothing
	 * runs on 1 April. `replaces` corrects a saved opening number, higher or lower, until the series issues its first
	 * number in that year (lead's decision, 23 Dec 2026); after that it never changes.
	 */
	async setOpeningNumber(input: OpeningNumberWrite, actor: string | null): Promise<OpeningNumberSaved> {
		await this.administratorOnly(
			actor,
			'opening_number_super_admin_only',
			'Only the Administrator role sets an opening number',
		);
		const settings = await this.numbering.get();
		const format = settings.series[input.type];
		const years = await this.numbers.years();
		const today = istDay(new Date());
		const registrations = input.gstRegistrationId ? await this.company.listRegistrations() : [];
		const problem = openingNumberProblem({
			type: input.type,
			format,
			gstRegistrationId: input.gstRegistrationId,
			registrationKnown: registrations.some((registration) => registration.id === input.gstRegistrationId),
			year: input.year,
			yearsOpen: seriesYearsOpen(input.type, format, today, years),
			lastNumber: input.lastNumber,
		});
		if (problem) throw new BadRequestException(codedRefusal(problem, problem, 'lastNumber'));
		const opening: OpeningNumber = {
			series: input.type,
			scope: seriesScope(input.type, input.gstRegistrationId),
			year: input.year,
			lastNumber: input.lastNumber,
			note: input.note,
			setBy: actor,
			setAt: new Date().toISOString(),
		};
		const result = await this.transactions.withTransaction(async (context) => {
			const kept = await this.allocator.setOpeningNumber(opening, input.replaces);
			const line = { ...opening };
			if (kept.outcome === 'set')
				await auditOrdersChange(this.audit, actor, 'orders.numbering.opening', 'settings', null, line, context);
			return kept;
		});
		if (result.outcome === 'already_set') {
			throw new ConflictException(
				codedRefusal(
					'opening_already_set',
					'An opening number is already saved for this series',
					'lastNumber',
					{
						lastNumber: result.opening.lastNumber,
					},
				),
			);
		}
		if (result.outcome === 'already_issued') {
			throw new ConflictException(
				codedRefusal('series_already_issued', 'This series has already issued a number in that year', 'year'),
			);
		}
		// A count that never restarts still prints the year it is issued in, when its format carries one.
		const printedYear = input.year === 'all' ? (seriesYearOf(input.type, today, years) ?? input.year) : input.year;
		return { opening, nextNumber: renderSeriesNumber(format, printedYear, input.lastNumber + 1) };
	}

	private rows(settings: DocumentNumberingSettings, years: NumberingYears): DocumentNumberingRow[] {
		const today = istDay(new Date());
		const booksYear = orderYearOf(today, years);
		// Each row in its own year: a GST paper in GST's year, every other in the books year (which a GST paper also
		// shows in when no GST year is in force today). numberingExamples writes the four fixed types and every series.
		const examples = numberingExamples(settings, (type) =>
			type === 'order' ? booksYear : (seriesYearOf(type, today, years) ?? booksYear),
		);
		const fixed: DocumentNumberingRow[] = (['order', 'parcel', 'return', 'paymentRequest'] as const).map(
			(type) => ({
				type,
				example: examples[type] as string,
				resetsEachYear: type === 'order' ? settings.order.kind === 'financialYearSequence' : false,
				locked: false,
				gst: false,
				scope: 'company',
			}),
		);
		return [
			...fixed,
			...NumberedDocumentType.options.map((type) => ({
				type,
				example: examples[type] as string,
				resetsEachYear: settings.series[type].reset === 'fy',
				locked: settings.lockedTypes.includes(type),
				gst: isGstDocument(type),
				scope: seriesScopeKind(type),
			})),
		];
	}
}
