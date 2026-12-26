import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
	CASH_SHEET_REASON_HEADER,
	CashSheetReason,
	type CashBox,
	type CashExplained,
	type CashSheet,
	type JournalVoucher,
	type VoucherSourceType,
} from '@saha-textile/contracts';
import {
	countedOn,
	istDay,
	settlementsOf,
	takeLate,
	turnBackLines,
	type AdminUserRepository,
	type CashRepository,
	type GeneralLedgerRepository,
	type LateTaken,
	type TransactionContext,
	type TurnedBack,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { RequestWithPrincipal } from '../auth/session.guard';
import { namesToAsk } from '../common/admin-names';
import { currentRequest } from '../common/request-context';
import { ADMIN_USER_REPOSITORY, CASH_REPOSITORY, GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';

/** Vouchers that bring in balances and entries kept elsewhere, taken as they were kept. */
export const AS_KEPT: ReadonlySet<string> = new Set<VoucherSourceType>(['import', 'convert']);

/** What a manager did with a sheet's difference is the sheet's own: it explains nothing. */
const THE_SHEET_S_OWN: ReadonlySet<string> = new Set<VoucherSourceType>(['cashSettlement', 'cashSuspenseRelease']);

/** What a voucher moves in one box. */
export interface CashInBox {
	inPaise: number;
	outPaise: number;
}

/** What a voucher's lines move on a ledger. */
export const cashOn = (voucher: Pick<JournalVoucher, 'lines'>, ledgerId: string): CashInBox | null => {
	const lines = voucher.lines.filter((line) => line.ledgerId === ledgerId);
	if (!lines.length) return null;
	return {
		inPaise: lines.reduce((sum, line) => sum + line.debitPaise, 0),
		outPaise: lines.reduce((sum, line) => sum + line.creditPaise, 0),
	};
};

const refOf = (voucher: JournalVoucher) => (voucher.source?.number ?? voucher.number).slice(0, 60);
const dayOf = (voucher: Pick<JournalVoucher, 'date' | 'ownDate'>) => voucher.ownDate ?? voucher.date;

/** Which closed sheet a voucher's cash in a box belongs on, by the voucher's and the box's id. */
export type LateSheets = ReadonlyMap<string, string>;
export const lateKey = (voucherId: string, boxId: string): string => `${voucherId}:${boxId}`;

/** What the entries made now do to one closed sheet. */
interface OnSheet {
	sheet: CashSheet;
	undoes: string | null;
	adds: CashExplained[];
	/** The entries whose lines go on this sheet. */
	vouchers: JournalVoucher[];
}

/**
 * Cash entered for a day whose cash sheet is closed (developer, 26 Dec 2026, "Cash for a closed day"; core
 * `cash/late-cash.ts` holds the sums). It goes on that day's sheet, not on the one open now, and explains a part of what
 * the count found short or over; the counted cash never changes. What a manager had only absorbed is turned back first,
 * so that the box holds what the entry takes. An entry that doesn't fit is refused, unless the person may manage cash
 * and gives a reason; then what is left stays open until someone settles it. Undoing such an entry brings the difference
 * back, and editing it moves only the change.
 *
 * Everything is written in the voucher's own transaction, after the box's turn is taken: of two entries at once, from
 * two people or two API copies, the second is judged on what the first left.
 */
@Injectable()
export class LateCashEntries {
	constructor(
		@Inject(CASH_REPOSITORY)
		private readonly repo: Pick<CashRepository, 'lastSheetOn' | 'saveSheet' | 'takeTurns'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'getVoucher'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post' | 'isSuperAdmin'>,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'holdersOf'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
	) {}

	/**
	 * Takes the late cash among these entries (a voucher, after the reversal of the version it replaces when it was
	 * edited) onto the sheets that counted it, and says which entry's line goes on which.
	 */
	async take(
		entries: readonly JournalVoucher[],
		boxes: Iterable<CashBox>,
		context: TransactionContext,
	): Promise<LateSheets> {
		const lineOn = new Map<string, string>();
		const [first] = entries;
		if (!first || first.kind === 'opening') return lineOn;
		const source = first.source?.type ?? '';
		if (AS_KEPT.has(source) || THE_SHEET_S_OWN.has(source)) return lineOn;
		const inTurn = [...boxes].sort((a, b) => a.ledgerId.localeCompare(b.ledgerId));
		for (const box of inTurn) {
			const moving = entries.filter((entry) => cashOn(entry, box.ledgerId));
			if (!moving.some((entry) => entry.reversalOfId || dayOf(entry) < istDay(new Date(entry.createdAt))))
				continue;
			await this.repo.takeTurns([`ledger:${box.ledgerId}`], null, context);
			for (const change of await this.changesOf(moving, box, context))
				if (await this.takeOnto(change, box, context))
					for (const voucher of change.vouchers) lineOn.set(lateKey(voucher.id, box.id), change.sheet.id);
		}
		return lineOn;
	}

	/** The closed sheets these entries belong on, each with what it takes in and what goes off it. */
	private async changesOf(
		entries: readonly JournalVoucher[],
		box: CashBox,
		context: TransactionContext,
	): Promise<OnSheet[]> {
		const changes = new Map<string, OnSheet>();
		const on = (sheet: CashSheet): OnSheet => {
			const change = changes.get(sheet.id) ?? { sheet, undoes: null, adds: [], vouchers: [] };
			changes.set(sheet.id, change);
			return change;
		};
		for (const voucher of entries) {
			const undone = voucher.reversalOfId ? await this.books.getVoucher(voucher.reversalOfId) : null;
			const counted = undone && (await this.repo.lastSheetOn(box.id, dayOf(undone), context));
			// The entry undone was a late one itself: it goes off its sheet, whatever day it is undone on.
			if (counted?.explained?.some((row) => row.voucherId === undone?.id)) {
				const change = on(counted);
				change.undoes = voucher.reversalOfId as string;
				change.vouchers.push(voucher);
				continue;
			}
			const day = dayOf(voucher);
			const enteredOn = istDay(new Date(voucher.createdAt));
			// What comes in after today's sheet was closed waits for the next one, as it always did.
			if (day >= enteredOn) continue;
			const sheet = await this.repo.lastSheetOn(box.id, day, context);
			if (!sheet || !countedOn(sheet, day)) continue;
			const change = on(sheet);
			change.vouchers.push(voucher);
			change.adds.push({
				voucherId: voucher.id,
				ref: refOf(voucher),
				what: voucher.narration.slice(0, 200),
				...(cashOn(voucher, box.ledgerId) as CashInBox),
				enteredOn,
				by: voucher.createdBy,
				reason: null,
			});
		}
		return [...changes.values()];
	}

	/** Judges and saves one sheet's change. False when it changes nothing there. */
	private async takeOnto(change: OnSheet, box: CashBox, context: TransactionContext): Promise<boolean> {
		const { sheet, undoes, adds } = change;
		const settledBy = new Map<string, JournalVoucher>();
		for (const { voucherId, releaseVoucherId } of settlementsOf(sheet))
			for (const id of [voucherId, releaseVoucherId]) {
				const voucher = id ? await this.books.getVoucher(id) : null;
				if (voucher) settledBy.set(voucher.id, voucher);
			}
		const reversed = new Set([...settledBy.values()].filter((v) => v.reversedById).map((v) => v.id));
		const taken = takeLate(sheet, { undoes, adds }, reversed);
		if (!taken) return false;
		// A sheet's change comes from one press: its entries are one voucher, or an edit's two.
		const voucher = change.vouchers.at(-1) as JournalVoucher;
		const reason = taken.fits ? null : await this.goOnBecause(sheet, voucher, box, taken);
		const made = new Set(adds.map((row) => row.voucherId));
		await this.turnBack(taken.turnedBack, settledBy, sheet, box, voucher, context);
		await this.repo.saveSheet(
			{
				...taken.sheet,
				explained: taken.sheet.explained?.map((row) =>
					made.has(row.voucherId) ? { ...row, reason: reason ?? row.reason } : row,
				),
				updatedAt: voucher.createdAt,
			},
			sheet.version,
			context,
		);
		await this.log.append(
			voucher.createdBy,
			'cash.sheet.late_entry',
			'cashSheet',
			sheet.id,
			[{ field: 'difference', before: taken.before / 100, after: taken.after / 100 }],
			{ box: box.name, date: sheet.date, entry: refOf(voucher), undoes, reason },
			context,
		);
		return true;
	}

	/**
	 * The reason an entry that doesn't fit is taken all the same. Staff are refused and told who to ask, never how much is
	 * short or over nor on which side; a person who may manage cash is shown both and asked for the reason, which comes
	 * with the same request made again. What no person asked for (a job, a message from a courier) goes on: its cash
	 * did move, and the difference it leaves is on the sheet.
	 */
	private async goOnBecause(
		sheet: CashSheet,
		voucher: JournalVoucher,
		box: CashBox,
		taken: LateTaken<CashSheet>,
	): Promise<string | null> {
		const request = currentRequest() as RequestWithPrincipal | undefined;
		const person = request?.principal;
		if (!request || person?.audience !== 'admin') return null;
		const { inPaise, outPaise } = cashOn(voucher, box.ledgerId) as CashInBox;
		const entry = { day: sheet.date, way: inPaise > outPaise ? 'in' : 'out' };
		if (!person.permissions.includes('cash.manage') && !(await this.ledger.isSuperAdmin(person))) {
			const names = await namesToAsk(
				this.admins,
				(await this.access.holdersOf('cash.manage')).map(({ userId }) => userId),
			);
			throw new ConflictException(accountsRefusal('cash_sheet_shut_ask', { ...entry, ...(names && { names }) }));
		}
		const reason = reasonOf(request.headers[CASH_SHEET_REASON_HEADER]);
		if (reason) return reason;
		throw new ConflictException(
			accountsRefusal('cash_sheet_shut', {
				...entry,
				amountINR: Math.abs(inPaise - outPaise) / 100,
				// Below nothing is short, above it over.
				beforeINR: taken.before / 100,
				afterINR: taken.after / 100,
			}),
		);
	}

	/**
	 * Turns back what a manager had only absorbed, on the day it was absorbed (or the first open day after it, by the
	 * late-document rule), before the entry's own cash is judged against what the box holds.
	 */
	private async turnBack(
		turnedBack: readonly TurnedBack[],
		settledBy: ReadonlyMap<string, JournalVoucher>,
		sheet: CashSheet,
		box: CashBox,
		voucher: JournalVoucher,
		context: TransactionContext,
	): Promise<void> {
		for (const [n, back] of turnedBack.entries()) {
			const { releaseVoucherId, voucherId, at } = back.settlement;
			const settled = settledBy.get(String(releaseVoucherId ?? voucherId));
			await this.ledger.post(
				{
					kind: 'journal',
					date: settled ? dayOf(settled) : istDay(new Date(at)),
					narration: `Cash ${back.paise < 0 ? 'short' : 'over'} explained by ${refOf(voucher)} · ${box.name} · ${sheet.date}`,
					lines: turnBackLines([back], box.ledgerId).map((line) => ({ ...line, locationId: box.locationId })),
					source: { type: 'cashSettlement', id: sheet.id, number: null },
					idempotencyKey: `cashSettlement:${sheet.id}:back:${voucher.id}:${n}`,
					late: 'automatic',
				},
				context,
				voucher.createdBy,
			);
		}
	}
}

/** The reason as it came in the header; null when none came, or one too short to be a reason. */
function reasonOf(header: string | string[] | undefined): string | null {
	if (typeof header !== 'string') return null;
	try {
		return CashSheetReason.parse(decodeURIComponent(header));
	} catch {
		return null;
	}
}
