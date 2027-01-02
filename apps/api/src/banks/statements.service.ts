import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	BankLayout,
	BankLayoutWrite,
	BankLine,
	BankLineQuery,
	BankLinePage,
	StatementPreview,
	StatementPreviewWrite,
	StatementSaveWrite,
} from '@saha-textile/contracts';
import {
	newLineKeys,
	statementLines,
	statementTotals,
	type BankRepository,
	type BankStatementRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { refuseOlderCopy } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { changedFields } from '../infra/settings-log';
import { BANK_REPOSITORY, BANK_STATEMENT_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * Bank statements (accounts brief BA4–BA6): a bank's layout is matched once and saved; a statement file's rows are
 * read by it into lines, each marked when already imported; the lines, corrected where needed, are saved only when
 * the statement's opening plus its lines come to its closing, each line once per account.
 */
@Injectable()
export class StatementsService {
	constructor(
		@Inject(BANK_STATEMENT_REPOSITORY) private readonly repo: BankStatementRepository,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'get'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** The date rules: a bank lists nothing dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	layouts(): Promise<BankLayout[]> {
		return this.repo.layouts();
	}

	/** One layout as it is saved: the second answer to a layout that was added. */
	async layout(id: string): Promise<BankLayout> {
		const layout = (await this.repo.layouts()).find((one) => one.id === id);
		if (!layout) throw new NotFoundException(accountsRefusal('bank_layout_unknown'));
		return layout;
	}

	/**
	 * BA5: a layout saved for the next file, over the one it was filled from. Next on the page saves it every time, so a
	 * layout sent as it stands is answered as it is, and nobody else's page is out of date for it. A change is saved with
	 * its line in the edit log.
	 */
	async saveLayout(
		{ expectedUpdatedAt, ...write }: BankLayoutWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BankLayout> {
		const columns = write.columns;
		const money =
			write.money === 'split'
				? columns.withdrawal !== null && columns.deposit !== null
				: columns.amount !== null && columns.drcr !== null;
		if (columns.date === null || columns.description === null || !money) throw refuse('bank_layout_incomplete');
		const layout: BankLayout = { ...write, id: write.id ?? `lay_${randomUUID()}`, updatedAt: now.toISOString() };
		return addingOnce(
			this.tx,
			'bankLayout',
			async (context) => {
				const stored = (await this.repo.layouts(context)).find((one) => one.id === layout.id);
				if (write.id && !stored) throw refuse('bank_layout_unknown');
				if (stored && isDeepStrictEqual({ ...stored, updatedAt: layout.updatedAt }, layout)) return stored;
				refuseOlderCopy(expectedUpdatedAt, stored?.updatedAt ?? null);
				await this.repo.saveLayout(layout, context);
				await this.log.append(
					principal?.userId ?? null,
					'bank.layout.save',
					'bankLayout',
					layout.id,
					changedFields(stored ?? null, layout),
					{ name: layout.name },
					context,
				);
				return layout;
			},
			({ id }) => ({ id }),
		);
	}

	private async account(id: string) {
		const account = await this.banks.get(id);
		if (!account) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		return account;
	}

	/** The key each line of a file is saved under; null for one the account already holds. */
	private async keysFor(id: string, lines: Parameters<typeof newLineKeys>[0]): Promise<(string | null)[]> {
		const days = lines.map((line) => line.date).sort();
		const stored = days.length ? await this.repo.inPeriod(id, days[0] as string, days.at(-1) as string) : [];
		return newLineKeys(lines, stored);
	}

	/** BA6's first look: the rows read by the layout, each line marked when the account already holds it. */
	async preview(id: string, write: StatementPreviewWrite): Promise<StatementPreview> {
		await this.account(id);
		const layout = (await this.repo.layouts()).find((l) => l.id === write.layoutId);
		if (!layout) throw refuse('bank_layout_unknown');
		const read = statementLines(write.rows, layout);
		const keys = await this.keysFor(id, read.lines);
		return {
			lines: read.lines.map((line, at) => ({ ...line, already: keys[at] === null })),
			problems: read.problems,
		};
	}

	/** "Save the lines": only when opening plus lines is the closing; lines held before are skipped. */
	async save(id: string, write: StatementSaveWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await this.account(id);
		const totals = statementTotals(write.openingPaise, write.lines, write.closingPaise);
		if (!totals.matches) throw refuse(`statement_totals_differ:${totals.computedPaise}`);
		const lastDate = write.lines.reduce((last, l) => (l.date > last ? l.date : last), '');
		await checkDay(this.dates, 'bankStatement.lineDate', lastDate, principal, { now, path: 'lines' });
		// B-08: a repeat within the file is its own line (numbered key); only lines held from an earlier import are skipped.
		const keys = await this.keysFor(id, write.lines);
		const at = now.toISOString();
		const importId = `imp_${randomUUID()}`;
		const fresh: BankLine[] = [];
		for (const [index, line] of write.lines.entries()) {
			const key = keys[index] as string | null;
			if (key === null) continue;
			fresh.push({
				...line,
				id: `bl_${randomUUID()}`,
				bankAccountId: id,
				key,
				importId,
				status: 'unmatched',
				match: null,
				rejectedKeys: [],
				createdAt: at,
			});
		}
		return this.tx.withTransaction(async (context) => {
			if (fresh.length) await this.repo.insertLines(fresh, context);
			const entry = {
				id: importId,
				bankAccountId: id,
				fileName: write.fileName,
				openingPaise: write.openingPaise,
				closingPaise: write.closingPaise,
				saved: fresh.length,
				skipped: write.lines.length - fresh.length,
				lastDate,
				at,
				by: principal?.userId ?? null,
			};
			await this.repo.insertImport(entry, context);
			return entry;
		});
	}

	lines(id: string, query: BankLineQuery): Promise<BankLinePage> {
		return this.repo.lines(id, query);
	}
}
