import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AdvancePaperKind,
	AdvanceUseWrite,
	BusinessSetOffShare,
	PartyOpeningUndoWrite,
	PurchaseEntry,
	SupplierPrepayments,
} from '@saha-textile/contracts';
import {
	advanceSetOffPosting,
	defaultStockLocation,
	entryOutstanding,
	entryPaymentStatus,
	isOpeningBillOwed,
	istDay,
	openingLeft,
	withoutSetOff,
	withSetOff,
	type DateRecordFacts,
	type LocationRepository,
	type PartyOpeningRepository,
	type PurchaseEntryRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { advanceUseFacts, billPaidFacts, entryOwedFacts } from '../date-rules/records-books';
import { ADVANCES_TO_SUPPLIERS, SupplierPrepaymentsService } from '../expense-bills/supplier-prepayments';
import {
	LOCATION_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { SupplierAdvances } from '../purchasing/supplier-advances';
import { OpeningBills } from './opening-bills';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
const stopped = (code: string) => new ConflictException(accountsRefusal(code));
const useKey = (useId: string): string => `advanceUse:${useId}`;

/** The paper an advance is set against, as both kinds of it are judged. */
interface AdvancePaper {
	kind: AdvancePaperKind;
	id: string;
	number: string;
	/** The days from which something is owed on it. */
	owed: DateRecordFacts;
	leftINR: number;
	locationId: string | null;
	party: string;
}

/**
 * Money paid to a supplier ahead set against a purchase entry or an opening bill (an expense bill's own set-off is on the
 * bill): Suppliers debited, Advances to suppliers credited, and the paper keeps it as one more payment, dated the day
 * typed. Every use of a supplier's advance takes the same claim, so two at once never use the same money.
 */
@Injectable()
export class AdvanceUsesService {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'findById' | 'save'>,
		@Inject(PARTY_OPENING_REPOSITORY) private readonly openings: Pick<PartyOpeningRepository, 'get'>,
		private readonly openingBills: OpeningBills,
		private readonly advances: SupplierAdvances,
		private readonly prepayments: SupplierPrepaymentsService,
		private readonly ledger: LedgerService,
		private readonly log: EditLogService,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'claimPrepayments'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** The date rules: the day an advance is set against a bill. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private async paper(supplierId: string, kind: AdvancePaperKind, id: string): Promise<AdvancePaper> {
		if (kind === 'openingBill') {
			const opening = await this.openings.get(id);
			if (opening?.businessId !== supplierId || !isOpeningBillOwed(opening))
				throw new NotFoundException(accountsRefusal('opening_not_found'));
			const { number, date, locationId, partyName: party } = opening;
			const owed = billPaidFacts({ billDate: date });
			return { kind, id, number, owed, leftINR: openingLeft(opening), locationId, party };
		}
		const entry = await this.entries.findById(id);
		if (entry?.supplierId !== supplierId || entry.status !== 'posted')
			throw new NotFoundException(accountsRefusal('advance_paper_not_found'));
		return {
			kind,
			id,
			number: String(entry.number),
			owed: entryOwedFacts(entry),
			leftINR: entryOutstanding(entry),
			locationId: entry.locationId,
			party: entry.supplierName,
		};
	}

	/** Sets one paper against the advance. The same press sent again changes nothing. */
	async use(
		supplierId: string,
		write: AdvanceUseWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<SupplierPrepayments> {
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		const useId = `adv_${write.requestKey}`;
		const advancesId = await this.ledger.ensureRoleLedger(...ADVANCES_TO_SUPPLIERS, by);
		const made = await this.transactions.withTransaction(async (context) => {
			await this.suppliers.claimPrepayments(supplierId, context);
			if (await this.ledger.voucherByKey(useKey(useId), context)) return null;
			const paper = await this.paper(supplierId, write.kind, write.id);
			const { advancesFrom } = await this.prepayments.view(supplierId);
			const stamp = await checkDay(this.dates, 'advanceUse.date', write.date, principal, {
				record: advanceUseFacts(paper.owed, advancesFrom),
				now,
			});
			if (write.amountINR > paper.leftINR) throw refuse('overpayment');
			const { heldINR } = await this.advances.of(supplierId);
			if (write.amountINR > heldINR) throw refuse('advance_short', { heldINR });
			const locationId = paper.locationId ?? defaultStockLocation(await this.locations.list());
			if (!locationId) throw refuse('books_need_a_location');
			const posted = await this.ledger.post(
				{
					date: write.date,
					narration: `Set against the advance · ${paper.number}`,
					lines: advanceSetOffPosting(write.amountINR, advancesId).map((line) => ({ ...line, locationId })),
					source: { type: 'advanceUse', id: supplierId, number: paper.number },
					idempotencyKey: useKey(useId),
					stamp,
					about: { party: paper.party },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					// A shut month is refused in words, never moved: the paper keeps the same day as its entry.
					late: 'never',
				},
				context,
				by,
			);
			const share: BusinessSetOffShare = {
				setOffId: useId,
				number: posted.number,
				date: write.date,
				amountINR: write.amountINR,
				from: 'advance',
			};
			if (paper.kind === 'openingBill') await this.openingBills.settle(paper.id, share, at, context);
			else await this.changeEntry(paper.id, at, by, context, (entry) => withSetOff(entry, share));
			return { number: paper.number };
		});
		if (made)
			await this.log.append(by, 'supplier.advanceUse', 'supplier', supplierId, [], {
				number: made.number,
				amountINR: write.amountINR,
			});
		return this.prepayments.view(supplierId);
	}

	/** Undoes one: its entry turned round on the same day, the paper owed again, the money held again. */
	async undo(
		supplierId: string,
		useId: string,
		write: PartyOpeningUndoWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<SupplierPrepayments> {
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		const on = istDay(now);
		const hold = await this.ledger.undoHold([useKey(useId)], on, on);
		if (hold) throw stopped(hold);
		const undone = await this.transactions.withTransaction(async (context) => {
			await this.suppliers.claimPrepayments(supplierId, context);
			const use = (await this.prepayments.view(supplierId)).uses.find((each) => each.useId === useId);
			if (!use) {
				if (await this.ledger.voucherByKey(`${useKey(useId)}:undo`, context)) return null;
				throw new NotFoundException(accountsRefusal('advance_use_not_found'));
			}
			const reversal = await this.ledger.undoByKeys(
				[useKey(useId)],
				{ on, reason: `Set-off on ${use.number} undone: ${write.reason}` },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			const row = { on, reason: write.reason, at, by, number: reversal?.number ?? null };
			if (use.kind === 'openingBill') await this.openingBills.unsettle(use.id, useId, row, at, context);
			else await this.changeEntry(use.id, at, by, context, (entry) => withoutSetOff(entry, useId, row) ?? entry);
			return use;
		});
		if (undone)
			await this.log.append(by, 'supplier.advanceUse.undo', 'supplier', supplierId, [], {
				number: undone.number,
				amountINR: undone.amountINR,
				reason: write.reason,
			});
		return this.prepayments.view(supplierId);
	}

	private async changeEntry(
		id: string,
		at: string,
		by: string | null,
		context: TransactionContext,
		to: (entry: PurchaseEntry) => PurchaseEntry,
	): Promise<void> {
		const entry = await this.entries.findById(id, context);
		if (!entry) throw stopped('purchase_entry_changed');
		const next = { ...to(entry), updatedAt: at, updatedBy: by };
		await this.entries.save({ ...next, paymentStatus: entryPaymentStatus(next) }, entry.version, context);
	}
}
