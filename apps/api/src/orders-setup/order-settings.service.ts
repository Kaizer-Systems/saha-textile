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
	GST_DOCUMENT_TYPES,
	NumberedDocumentType,
	OrderSettings,
	type DocumentNumberingRow,
	type DocumentNumberingWrite,
	type OpeningNumber,
	type OpeningNumberSaved,
	type OpeningNumberWrite,
	type OrderSettingsWrite,
} from '@saha-textile/contracts';
import {
	COMPANY_NUMBER_SCOPE,
	istDay,
	numberingExamples,
	openingNumberProblem,
	orderFormatProblems,
	orderSeriesKey,
	orderYearOf,
	renderSeriesNumber,
	seriesFormatProblems,
	seriesScope,
	seriesScopeKind,
	seriesYearOf,
	seriesYearsOpen,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type NumberAllocatorPort,
	type NumberingYears,
	type OrderSettingsRepository,
	type RoleRepository,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { codedRefusal } from '../common/coded-refusal';
import {
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	NUMBER_ALLOCATOR,
	ORDER_SETTINGS_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import { DocumentNumbersService } from './document-numbers.service';
import { auditOrdersChange, refuseStale } from './orders-audit';

/**
 * Settings › Orders (named order settings) and document numbers (`DEC-NUMBERING`; table accepted
 * 2026-11-20 except the order row, which stays a setting). A series that has issued a number is
 * locked; GST formats must fit 16 characters; every series stays unique once separators go; a count that restarts
 * each year carries the year (GL-3); a running order number never starts at or below one already printed (B-24).
 * Opening numbers (go-live in the middle of a year) are set here, once, by the Administrator role.
 */
@Injectable()
export class OrderSettingsService {
	constructor(
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		@Inject(NUMBER_ALLOCATOR)
		private readonly allocator: Pick<
			NumberAllocatorPort,
			'peek' | 'highestRunningNumber' | 'setOpeningNumber' | 'openingNumbers'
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
	) {}

	getSettings(): Promise<OrderSettings> {
		return this.settings.get();
	}

	/** A super admin holds the active Administrator role (never the coarse session role). */
	private async superAdmin(userId: string | null): Promise<boolean> {
		return this.access ? this.access.isAdministrator(userId) : false;
	}

	/** Only a super admin changes the PayPal cancellation charge (owner, 28 Nov). */
	async saveSettings(input: OrderSettingsWrite, actor: string | null): Promise<OrderSettings> {
		const current = await this.settings.get();
		if (input.paypalCancelChargePercent !== current.paypalCancelChargePercent && !(await this.superAdmin(actor)))
			throw new ForbiddenException('paypal_cancel_charge_super_admin_only');
		const next = OrderSettings.parse({ ...input, updatedAt: new Date().toISOString(), updatedBy: actor });
		const saved = await refuseStale(
			() => this.settings.save(next, input.revision),
			'Someone else changed the order settings first',
		);
		await auditOrdersChange(this.audit, actor, 'orders.settings', 'settings', null, { ...input });
		return saved;
	}

	async getNumbering(): Promise<{
		settings: DocumentNumberingSettings;
		rows: DocumentNumberingRow[];
		openingNumbers: OpeningNumber[];
	}> {
		const settings = await this.numbering.get();
		return {
			settings,
			rows: this.rows(settings, await this.numbers.years()),
			openingNumbers: await this.allocator.openingNumbers(),
		};
	}

	async saveNumbering(
		input: DocumentNumberingWrite,
		actor: string | null,
	): Promise<{ settings: DocumentNumberingSettings; rows: DocumentNumberingRow[]; openingNumbers: OpeningNumber[] }> {
		const current = await this.numbering.get();
		const next = DocumentNumberingSettings.parse({
			...current,
			...input,
			lockedTypes: current.lockedTypes,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		const years = await this.numbers.years();
		const issues = NumberedDocumentType.options.flatMap((type) =>
			seriesFormatProblems(type, next.series[type], next, current.series[type]).map((problem) => ({
				path: `series.${type}`,
				message: problem,
				code: problem,
			})),
		);
		for (const problem of await this.orderProblems(next, years))
			issues.push({ path: 'order', message: problem, code: problem });
		if (issues.length) throw new BadRequestException({ message: 'Validation failed', issues });
		const saved = await refuseStale(
			() => this.numbering.save(next, input.revision),
			'Someone else changed the number formats first',
		);
		// Every series whose format changed, with what it was and what it is now.
		const changed = Object.fromEntries(
			NumberedDocumentType.options
				.filter((type) => JSON.stringify(current.series[type]) !== JSON.stringify(saved.series[type]))
				.map((type) => [type, { before: current.series[type], after: saved.series[type] }]),
		);
		await auditOrdersChange(this.audit, actor, 'orders.numbering', 'settings', null, {
			order: saved.order,
			orderBefore: current.order,
			series: changed,
		});
		return {
			settings: saved,
			rows: this.rows(saved, years),
			openingNumbers: await this.allocator.openingNumbers(),
		};
	}

	/**
	 * B-24: a running order number's first number under the format being saved, checked against the highest number the
	 * register holds after the same prefix. Other order formats have nothing to move back.
	 */
	private async orderProblems(next: DocumentNumberingSettings, years: NumberingYears) {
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
	 * runs on 1 April. `replaces` corrects a saved opening number upwards while nothing was issued.
	 */
	async setOpeningNumber(input: OpeningNumberWrite, actor: string | null): Promise<OpeningNumberSaved> {
		if (!(await this.superAdmin(actor))) {
			throw new ForbiddenException(
				codedRefusal('opening_number_super_admin_only', 'Only the Administrator role sets an opening number'),
			);
		}
		const settings = await this.numbering.get();
		const format = settings.series[input.type];
		const years = await this.numbers.years();
		const today = istDay(new Date());
		const registrations = input.gstRegistrationId ? await this.company.listRegistrations() : [];
		const problem =
			openingNumberProblem({
				type: input.type,
				format,
				gstRegistrationId: input.gstRegistrationId,
				registrationKnown: registrations.some((registration) => registration.id === input.gstRegistrationId),
				year: input.year,
				yearsOpen: seriesYearsOpen(input.type, format, today, years),
				lastNumber: input.lastNumber,
			}) ?? (input.replaces !== null && input.lastNumber <= input.replaces ? 'opening_not_higher' : null);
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
		const result = await this.allocator.setOpeningNumber(opening, input.replaces);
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
		await auditOrdersChange(this.audit, actor, 'orders.numbering.opening', 'settings', null, { ...opening });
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
				gst: GST_DOCUMENT_TYPES.includes(type),
				scope: seriesScopeKind(type),
			})),
		];
	}
}
