import { randomUUID } from 'node:crypto';

import { BadRequestException, Controller, Get, Header, Inject, Injectable, Optional, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BooksExportQuery,
	TrialBalanceQuery,
	VoucherKind,
	type BooksExportFile,
	type ChartOfAccounts,
	type JournalVoucher,
	type TrialBalanceView,
} from '@saha-textile/contracts';
import {
	TALLY_GROUPS,
	csvText,
	dayBefore,
	financialYearOfDay,
	tallyXml,
	yearFigures,
	indiaStampOf,
	type AuditLogRepository,
	type CompanyRepository,
	type GeneralLedgerRepository,
	type YearCloseRepository,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { yearStartMonthOf } from '../common/company-year';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BooksViewDays } from '../date-rules/books-view-days';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { API_TAGS } from '../openapi-tags';
import { BooksReportsService } from './books-reports.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

const MAX_VOUCHERS = 20_000;
const rupees = (paise: number) => (paise / 100).toFixed(2);
const PLACED = new Set(Object.values(TALLY_GROUPS));

/**
 * Export the books (accounts brief W4): a TallyPrime file (ledgers with their opening balances and every voucher as a
 * journal), the trial balance in our import template's columns, every ledger line, or the edit log. Every export is
 * logged (who, when, what period); no personal numbers ever leave (payroll's are never part of the books).
 */
@Injectable()
export class BooksExportService {
	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'listVouchers' | 'balancesAt' | 'getVoucher'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart' | 'balancesAtLocations'>,
		@Inject(BooksReportsService) private readonly reports: Pick<BooksReportsService, 'auditRows'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		/** V-18: the year closes, whose profit voucher a year's last day reads without; last so older callers work. */
		@Optional()
		@Inject(YEAR_CLOSE_REPOSITORY)
		private readonly years: Pick<YearCloseRepository, 'get'> | null = null,
		/** The month the company's books year starts in (Settings › Company); without it, that setting's default. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		/** A day only looked at: not after today, nor before the books and their oldest entry. */
		@Inject(BooksViewDays) private readonly viewed: Pick<BooksViewDays, 'check' | 'checkRange'> | null = null,
	) {}

	/** The books year a day falls in, by the company's own setting (Settings › Company); no month is written here. */
	private async booksYear(day: string) {
		return financialYearOfDay(day, yearStartMonthOf((await this.company?.getProfile()) ?? null));
	}

	/** V-18: the profit voucher of the year a day ends, while it stands; null on any other day. */
	private async profitVoucherEnding(day: string): Promise<JournalVoucher | null> {
		const year = await this.booksYear(day);
		if (!this.years || year.to !== day) return null;
		const id = (await this.years.get(year.label))?.profitVoucherId;
		const voucher = id ? await this.books.getVoucher(id) : null;
		return voucher && !voucher.reversedById ? voucher : null;
	}

	/**
	 * A trial balance's figures as at a day (U4, W4; V-18): the year's income and expense, earlier years' profit carried
	 * into the profit and loss account, and on a year's last day the books as they were before its closing: the profit
	 * voucher left out as the closing entries are, so the day never mixes before and after.
	 */
	async trialFigures(
		day: string,
		principal: AuthenticatedPrincipal | undefined,
		only: readonly string[],
		chart: Pick<ChartOfAccounts, 'ledgers'>,
	): Promise<{ balances: Record<string, number>; beforeClosing: boolean }> {
		const profit = await this.profitVoucherEnding(day);
		// The eve of the books year the day falls in: the same year, by the same setting, as the profit voucher's.
		const eve = dayBefore((await this.booksYear(day)).from);
		const [closing, opening] = await Promise.all([
			this.ledger.balancesAtLocations(day, principal, only, profit?.lines ?? []),
			this.ledger.balancesAtLocations(eve, principal, only),
		]);
		// Income and expense for the year so far; earlier years' profit in the profit and loss account.
		return { balances: yearFigures(chart.ledgers, closing, opening), beforeClosing: !!profit };
	}

	/**
	 * R2-10: what each ledger opens with on `day`, as Tally keeps its books: income and expense by what this books year
	 * took before that day, so nothing on the year's first day, and the earlier years' result in the profit and loss
	 * account, whether or not those years are closed yet.
	 */
	private async openingFigures(
		day: string,
		principal: AuthenticatedPrincipal | undefined,
		only: readonly string[],
		chart: Pick<ChartOfAccounts, 'ledgers'>,
	): Promise<Record<string, number>> {
		const { from } = await this.booksYear(day);
		const [opening, earlier] = await Promise.all([
			this.ledger.balancesAtLocations(dayBefore(day), principal, only),
			this.ledger.balancesAtLocations(dayBefore(from), principal, only),
		]);
		return yearFigures(chart.ledgers, opening, earlier);
	}

	/** U4 Trial balance on screen (V-18): the same figures as the export. */
	async trialBalance(
		query: TrialBalanceQuery,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<TrialBalanceView> {
		await this.viewed?.check(query.on, 'on');
		const only = query.locationId ? [query.locationId] : [];
		const figures = await this.trialFigures(query.on, principal, only, await this.ledger.chart());
		return { on: query.on, ...figures };
	}

	private async vouchers(from: string, to: string): Promise<JournalVoucher[]> {
		const out: JournalVoucher[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.books.listVouchers({
				from,
				to,
				kinds: VoucherKind.options,
				search: '',
				page,
				pageSize: 500,
			});
			if (found.total > MAX_VOUCHERS) throw new BadRequestException(accountsRefusal('export_too_large'));
			out.push(...found.items);
			if (out.length >= found.total || !found.items.length) return out;
		}
	}

	async export(query: BooksExportQuery, principal: AuthenticatedPrincipal | undefined): Promise<BooksExportFile> {
		if (query.from > query.to) throw new BadRequestException(accountsRefusal('report_period_backwards'));
		await this.viewed?.checkRange(query);
		const only = query.locationId ? [query.locationId] : [];
		const chart = await this.ledger.chart();
		const groups = new Map(chart.groups.map((g) => [g.id, g]));
		const ledgers = new Map(chart.ledgers.map((l) => [l.id, l]));
		/** A ledger's place: the nearest group up its chain that Tally has a primary group for. */
		const placeOf = (groupId: string): string | null => {
			let group = groups.get(groupId);
			while (group) {
				if (group.systemKey && PLACED.has(group.systemKey)) return group.systemKey;
				group = group.parentId ? groups.get(group.parentId) : undefined;
			}
			return null;
		};
		const nameOf = (id: string) => ledgers.get(id)?.name ?? id;
		const groupName = (groupId: string) => groups.get(groupId)?.name ?? '';
		const inScope = (locationId: string) => !only.length || only.includes(locationId);
		let file: BooksExportFile;
		if (query.format === 'trial_balance_csv') {
			const { balances } = await this.trialFigures(query.to, principal, only, chart);
			file = {
				fileName: `trial-balance-${query.to}.csv`,
				text: csvText(
					['Ledger', 'Group', 'Debit', 'Credit'],
					chart.ledgers
						.filter((l) => balances[l.id])
						.map((l) => {
							const b = balances[l.id] as number;
							return [l.name, groupName(l.groupId), b > 0 ? rupees(b) : '', b < 0 ? rupees(-b) : ''];
						}),
				),
			};
		} else if (query.format === 'ledger_lines_csv') {
			const rows = (await this.vouchers(query.from, query.to)).flatMap((v) =>
				v.lines
					.filter((l) => inScope(l.locationId))
					.map((l) => [
						v.date,
						v.number,
						v.kind,
						nameOf(l.ledgerId),
						l.locationId,
						l.narration || v.narration,
						l.debitPaise ? rupees(l.debitPaise) : '',
						l.creditPaise ? rupees(l.creditPaise) : '',
					]),
			);
			file = {
				fileName: `ledger-lines-${query.from}-to-${query.to}.csv`,
				text: csvText(['Date', 'Voucher', 'Kind', 'Ledger', 'Location', 'Narration', 'Debit', 'Credit'], rows),
			};
		} else if (query.format === 'edit_log_csv') {
			// Every change of the period, newest first. A period with more than the audit log is read for is refused
			// (a shorter period is asked for), never handed over as its newest part.
			const log = await this.reports.auditRows({ from: query.from, to: query.to });
			if (!log.complete) throw new BadRequestException(accountsRefusal('export_too_large'));
			const rows = [...log.rows].sort((a, b) => b.at.localeCompare(a.at));
			file = {
				fileName: `edit-log-${query.from}-to-${query.to}.csv`,
				text: csvText(
					['When (India time)', 'Who', 'What', 'Record', 'Change'],
					rows.map((r) => [
						indiaStampOf(r.at),
						r.who,
						r.action,
						`${r.entityType ?? ''} ${r.entityId ?? ''}`.trim(),
						r.detail,
					]),
				),
			};
		} else {
			const opening = await this.openingFigures(query.from, principal, only, chart);
			const vouchers = (await this.vouchers(query.from, query.to)).filter((v) => v.source?.type !== 'yearClose');
			file = {
				fileName: `tally-${query.from}-to-${query.to}.xml`,
				text: tallyXml(
					chart.ledgers.map((l) => ({
						name: l.name,
						groupKey: placeOf(l.groupId),
						openingPaise: opening[l.id] ?? 0,
					})),
					vouchers.flatMap((v) => {
						const lines = v.lines
							.filter((l) => inScope(l.locationId))
							.map((l) => ({ ledger: nameOf(l.ledgerId), debitPaise: l.debitPaise - l.creditPaise }));
						return lines.length ? [{ number: v.number, date: v.date, narration: v.narration, lines }] : [];
					}),
				),
			};
		}
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: principal?.userId ?? null,
			targetUserId: null,
			audience: 'admin',
			action: 'accounts.export',
			entityType: 'books',
			entityId: null,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: { format: query.format, from: query.from, to: query.to, locationId: query.locationId ?? null },
			requestId: null,
			ipHash: null,
			createdAt: new Date().toISOString(),
		} as never);
		return file;
	}
}

/** Accounts › Reports › Trial balance (U4; V-18). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/trial-balance')
export class TrialBalanceController {
	constructor(private readonly exports: BooksExportService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'trialBalance',
		summary: 'A trial balance as at a day: the year’s figures, before closing on a year’s last day (U4)',
	})
	trialBalance(
		@Query(new ZodValidationPipe(TrialBalanceQuery)) query: TrialBalanceQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.exports.trialBalance(query, principal);
	}
}

/** Accounts › Import › Export the books (W4). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/export')
export class BooksExportController {
	constructor(private readonly exports: BooksExportService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'booksExport', summary: 'Export the books for the CA or another program (W4)' })
	export(
		@Query(new ZodValidationPipe(BooksExportQuery)) query: BooksExportQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.exports.export(query, principal);
	}
}
