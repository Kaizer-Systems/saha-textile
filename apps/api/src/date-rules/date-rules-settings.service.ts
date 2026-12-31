import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	type AuditFieldDiff,
	AuditLog,
	type DateLawRow,
	type DateRulesView,
	DateRulesSettings,
	type DateRulesWrite,
	type EmployeeDayRules,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	addDays,
	type AdminUserRepository,
	type AuditLogRepository,
	type CompanyRepository,
	countWindowFrom,
	type DateRulesRepository,
	eInvoiceDuty,
	entryInForce,
	entryTestedOn,
	financialYearOfDay,
	type InventorySettingsRepository,
	istDay,
	RECORDS_KEPT_SETS,
	recordsKeptFrom,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { adminNames } from '../common/admin-names';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { BooksStartReader } from '../company/books-start';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	DATE_RULES_REPOSITORY,
	INVENTORY_SETTINGS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { refuseStale } from '../orders-setup/orders-audit';
import { agesIn, LABOUR_SET, PENSION_AGE, PENSION_PUT_OFF_AGE } from '../payroll/pension-law';

/** The rule sets the page's values and locked rows are read from. */
const LAW_SETS = ['RS-LIMITS', LABOUR_SET, 'RS-STOCK', ...RECORDS_KEPT_SETS] as const;

/** The settings a person changes, as the log of changes names them. */
const flat = ({ lateAfterDays, ...own }: Omit<DateRulesSettings, 'revision' | 'updatedAt' | 'updatedBy'>) => ({
	...Object.fromEntries(Object.entries(lateAfterDays).map(([kind, days]) => [`lateAfterDays.${kind}`, days])),
	...own,
});

/**
 * Settings › Date rules (Part 9, Q11 and Q12): the company's own numbers, and beside them, locked, what the law and the
 * books fix. The law's values are read from dated rule data on the day the page is opened and are never kept here. How
 * far a stock count may be worked back or forward to the year's end stays the one field the year's close reads
 * (`InventorySettings.yearEndCount`): it is changed here, in the transaction that saves the rest.
 */
@Injectable()
export class DateRulesSettingsService {
	constructor(
		@Inject(DATE_RULES_REPOSITORY) private readonly settings: DateRulesRepository,
		@Inject(INVENTORY_SETTINGS_REPOSITORY)
		private readonly stock: Pick<InventorySettingsRepository, 'get' | 'setCountRollDays'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(BooksStartReader) private readonly books: Pick<BooksStartReader, 'booksStart'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	async view(now = new Date()): Promise<DateRulesView> {
		const [settings, countRollDays, profile] = [
			await this.settings.get(),
			await this.countRollDays(),
			await this.company.getProfile(),
		];
		const today = istDay(now);
		const yearEnd = financialYearOfDay(today, yearStartMonthOf(profile)).to;
		const entries = await this.lawEntries();
		const { updatedBy } = settings;
		return {
			settings,
			countRollDays,
			law: this.law(entries, today, yearEnd),
			yearEnd,
			rows: this.rows(
				entries,
				today,
				profile?.booksStartOn ?? (await this.books.booksStart()).proposed,
				(profile?.yearTurnovers ?? []).map(({ financialYear, businessINR, professionINR }) => ({
					financialYear,
					turnoverINR: businessINR + professionINR,
				})),
			),
			updatedByName: (updatedBy && (await adminNames(this.admins, [updatedBy])).get(updatedBy)) || null,
		};
	}

	/** The ages for work on every joining day the law's data knows, with the company's own youngest age. */
	async workingAges(): Promise<Omit<EmployeeDayRules, 'today'>> {
		const entries = await this.templates.ruleSetEntries(LABOUR_SET);
		const ages = (key: string) => agesIn(entries, key);
		return {
			youngest: ages('youngest_working_age'),
			adult: ages('adolescent_age_upto'),
			pensionUntil: ages(PENSION_AGE),
			pensionPutOffUntil: ages(PENSION_PUT_OFF_AGE),
			own: (await this.settings.get()).youngestAge,
		};
	}

	/** Saves over the settings this page was opened with; the law's youngest age is the lowest the company's may be. */
	async save(body: DateRulesWrite, actor: string | null, now = new Date()): Promise<DateRulesView> {
		const { countRollDays, revision, ...own } = body;
		const youngest = entryInForce(await this.lawEntries(), 'youngest_working_age', istDay(now))?.count?.value;
		if (own.youngestAge !== null && youngest !== undefined && own.youngestAge < youngest)
			throw new BadRequestException(
				codedRefusal(
					'age_below_law',
					`Nobody younger than ${youngest} may be employed, so the youngest age can't be lower.`,
					'youngestAge',
					{ age: youngest },
				),
			);
		await refuseStale(
			() =>
				this.transactions.withTransaction(async (context) => {
					const before = { ...flat(await this.settings.get()), countRollDays: await this.countRollDays() };
					const after: Record<string, unknown> = { ...flat(own), countRollDays };
					const diffs = Object.entries(before)
						.filter(([field, value]) => field in after && after[field] !== value)
						.map(([field, value]): AuditFieldDiff => ({ field, before: value, after: after[field] }));
					await this.settings.save(
						DateRulesSettings.parse({ ...own, revision, updatedAt: now.toISOString(), updatedBy: actor }),
						revision,
						context,
					);
					if (diffs.some(({ field }) => field === 'countRollDays'))
						await this.stock.setCountRollDays(countRollDays, context);
					if (diffs.length) await this.audit.append(this.entry(actor, diffs, now), context);
				}),
			'Someone else changed the date rules first',
		);
		return this.view(now);
	}

	private entry(actorUserId: string | null, diffs: AuditFieldDiff[], now: Date): AuditLog {
		return AuditLog.parse({
			id: `audit_${randomUUID()}`,
			actorUserId,
			audience: 'admin',
			action: 'date_rules.settings.update',
			entityType: 'settings',
			retentionTier: 'financial_security',
			diffs,
			createdAt: now.toISOString(),
		});
	}

	private async countRollDays(): Promise<number | null> {
		return (await this.stock.get()).yearEndCount?.rollDays ?? null;
	}

	private async lawEntries(): Promise<TaxRuleEntry[]> {
		const entries: TaxRuleEntry[] = [];
		for (const code of LAW_SETS) entries.push(...(await this.templates.ruleSetEntries(code)));
		return entries;
	}

	private law(entries: TaxRuleEntry[], today: string, yearEnd: string): DateRulesView['law'] {
		const years = (key: string) => entryInForce(entries, key, today)?.count?.value ?? null;
		const counted = (key: string) => entryTestedOn(entries, key, { date: 'year_end', day: yearEnd });
		const window = countWindowFrom(counted('count_window') ?? {});
		return {
			youngestAge: years('youngest_working_age'),
			adultAge: years('adolescent_age_upto'),
			countRollDays: counted('count_roll_days')?.days ?? null,
			countWindow: window && {
				from: `${yearEnd.slice(0, 8)}${String(window.fromDayOfLastMonth).padStart(2, '0')}`,
				to: addDays(yearEnd, window.daysAfterYearEnd),
			},
		};
	}

	/** What nobody sets: the page has a sentence for each, and these are the values and sources it names. */
	private rows(
		entries: TaxRuleEntry[],
		today: string,
		booksStart: string | null,
		turnovers: { financialYear: string; turnoverINR: number }[],
	): DateLawRow[] {
		const own = (key: DateLawRow['key'], values: DateLawRow['values'] = {}): DateLawRow => ({
			key,
			inForceOn: null,
			source: null,
			values,
		});
		/** Read from the law's dated data: in force today, with the law's own words for where it stands. */
		const law = (key: DateLawRow['key'], keys: string[], values: DateLawRow['values'] = {}): DateLawRow => {
			const found = keys.flatMap((name) => entryInForce(entries, name, today) ?? []);
			if (found.length < keys.length) return own(key);
			return { key, inForceOn: today, source: found.map(({ source }) => source).join(' · '), values };
		};
		const count = (key: string) => entryInForce(entries, key, today)?.count?.value ?? 0;
		const { reportWithinDays } = eInvoiceDuty({ day: today, turnovers, limits: entries, law: entries });
		const keptFrom = recordsKeptFrom(today, entries);
		return [
			own('books_start', booksStart ? { day: booksStart, eve: addDays(booksStart, -1) } : {}),
			own('gst_filed'),
			own('year_finalised'),
			own('months_ended'),
			own('not_future'),
			law('credit_deadlines', ['itc_claim_deadline', 'credit_note_deadline']),
			law('einvoice_window', ['einvoice_report_days'], reportWithinDays ? { days: reportWithinDays } : {}),
			law('working_age', ['youngest_working_age'], { age: count('youngest_working_age') }),
			law('records_kept', ['records_keep_months'], {
				months: count('records_keep_months'),
				...(keptFrom ? { from: keptFrom } : {}),
			}),
		];
	}
}
