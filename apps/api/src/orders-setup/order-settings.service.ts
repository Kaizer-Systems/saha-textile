import { BadRequestException, ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	DocumentNumberingSettings,
	GST_DOCUMENT_TYPES,
	NumberedDocumentType,
	OrderSettings,
	type DocumentNumberingRow,
	type DocumentNumberingWrite,
	type OrderSettingsWrite,
} from '@saha-textile/contracts';
import {
	fiscalYearOf,
	istDay,
	numberingExamples,
	seriesFormatProblems,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type DocumentNumberingRepository,
	type OrderSettingsRepository,
	type RoleRepository,
	SUPER_ADMIN_ROLE_KEY,
} from '@saha-textile/core-domain';

import {
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import { auditOrdersChange, refuseStale } from './orders-audit';

/**
 * Settings › Orders (named order settings) and document numbers (`DEC-NUMBERING`; table accepted
 * 2026-11-20 except the order row, which stays a setting). A series that has issued a number is
 * locked; GST formats must fit 16 characters; every series stays unique once separators go.
 */
@Injectable()
export class OrderSettingsService {
	constructor(
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional() @Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'> | null = null,
	) {}

	getSettings(): Promise<OrderSettings> {
		return this.settings.get();
	}

	/** A super admin holds the active Administrator role (never the coarse session role). */
	private async superAdmin(userId: string | null): Promise<boolean> {
		if (!userId || !this.roles || !this.assignments) return false;
		const role = await this.roles.findByKey(SUPER_ADMIN_ROLE_KEY);
		return !!role && !!(await this.assignments.findActive(userId, role.id));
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

	async getNumbering(): Promise<{ settings: DocumentNumberingSettings; rows: DocumentNumberingRow[] }> {
		const settings = await this.numbering.get();
		return { settings, rows: this.rows(settings) };
	}

	async saveNumbering(
		input: DocumentNumberingWrite,
		actor: string | null,
	): Promise<{ settings: DocumentNumberingSettings; rows: DocumentNumberingRow[] }> {
		const current = await this.numbering.get();
		const next = DocumentNumberingSettings.parse({
			...current,
			...input,
			lockedTypes: current.lockedTypes,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		const issues = NumberedDocumentType.options.flatMap((type) =>
			seriesFormatProblems(type, next.series[type], next, current.series[type]).map((problem) => ({
				path: `series.${type}`,
				message: problem,
				code: problem,
			})),
		);
		if (issues.length) throw new BadRequestException({ message: 'Validation failed', issues });
		const saved = await refuseStale(
			() => this.numbering.save(next, input.revision),
			'Someone else changed the number formats first',
		);
		await auditOrdersChange(this.audit, actor, 'orders.numbering', 'settings', null, { order: saved.order });
		return { settings: saved, rows: this.rows(saved) };
	}

	private rows(settings: DocumentNumberingSettings): DocumentNumberingRow[] {
		// numberingExamples writes the four fixed types and every series, so each example below is there.
		const examples = numberingExamples(settings, fiscalYearOf(istDay(new Date())));
		const fixed: DocumentNumberingRow[] = (['order', 'parcel', 'return', 'paymentRequest'] as const).map(
			(type) => ({
				type,
				example: examples[type] as string,
				resetsEachYear: type === 'order' ? settings.order.kind === 'financialYearSequence' : false,
				locked: false,
				gst: false,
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
			})),
		];
	}
}
