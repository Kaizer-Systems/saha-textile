import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type {
	PurchaseEntry,
	PurchaseReturn,
	PurchaseReturnWriteOffChecks,
	PurchaseReturnWriteOffWrite,
} from '@saha-textile/contracts';
import {
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	canWriteOffKeptOut,
	claimedBesides,
	formatRupees,
	keptOutWriteOffPosting,
	returnByItsBill,
	statusBeforeWriteOff,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { PURCHASE_ENTRY_REPOSITORY, PURCHASE_RETURN_REPOSITORY } from '../infra/tokens';
import { BooksPostingService, keptOutWriteOffKeys } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { PurchaseLocations } from './purchase-locations';
import { PurchasingSupport, missing, refuse } from './purchasing-support';

const BOOKS_LOCKED = 'The books for that day are closed for purchases or stock.';

/** Why an undo stops, by the ledger's own code (`undoHold`). */
const HELD: Record<string, string> = {
	undo_bank_matched: 'A bank statement line is matched to its entry. Unmatch the line first.',
	undo_cash_sheet_closed: 'The cash sheet of its day is closed.',
	undo_gst_filed: 'The GST return holding its input tax is filed, and a filed month never reopens.',
	undo_in_future: 'It can’t be undone on a day after today.',
};

/**
 * "The supplier will not take them back": the other end of a return the goods check made (the first is sending it). The
 * damaged or missing pieces never entered stock, but the bill put their cost in Stock in hand; written off, that cost
 * goes to Stock loss and the input tax claimed on it is taken back, dated today. No stock moves and the supplier is still
 * owed the whole bill. Undo turns the entries round and gives the return back the status it had.
 *
 * Both save the purchase entry too, so the entry can't be voided at the same moment: a voided entry already took this
 * cost out of stock.
 */
@Injectable()
export class PurchaseReturnWriteOffService {
	constructor(
		@Inject(PURCHASE_RETURN_REPOSITORY)
		private readonly returns: Pick<PurchaseReturnRepository, 'findById' | 'save' | 'forEntry'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'findById' | 'save'>,
		@Inject(PurchasingSupport)
		private readonly support: Pick<
			PurchasingSupport,
			'today' | 'nameOf' | 'guardStale' | 'inTransaction' | 'record'
		>,
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'registrationIdAt' | 'defaultId'>,
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'keptOutWrittenOff'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'dayOpenFor' | 'undoHold' | 'undoByKeys'>,
	) {}

	private async load(id: string): Promise<{ doc: PurchaseReturn; entry: PurchaseEntry }> {
		const doc = await this.returns.findById(id);
		if (!doc) throw missing('Purchase return');
		const entry = await this.entries.findById(doc.purchaseEntryId);
		if (!entry) throw missing('Purchase entry');
		return { doc, entry };
	}

	/**
	 * A draft's figures by what the other returns have left of its bill. Read after the entry, which every one of them
	 * saves: a write-off saves it over the version read here, so one sent or cancelled meanwhile stops it. A return that
	 * was sent and then cancelled keeps the figures of its paper.
	 */
	private figured(doc: PurchaseReturn, entry: PurchaseEntry, returned: readonly PurchaseReturn[]): PurchaseReturn {
		return doc.status === 'draft' ? returnByItsBill(doc, entry, returned) : doc;
	}

	/** Whether the books take the entries that day: the stock part, and the purchases part when input tax moves. */
	private async booksOpen(doc: PurchaseReturn, on: string, inputTaxINR: number, mayPost: boolean): Promise<boolean> {
		const place = doc.locationId ?? (await this.places.defaultId());
		const registration = place ? await this.places.registrationIdAt({ id: place }) : null;
		if (!(await this.ledger.dayOpenFor(on, 'purchaseReturn', registration, mayPost))) return false;
		return !inputTaxINR || this.ledger.dayOpenFor(on, 'purchaseItcReversal', registration, mayPost);
	}

	/** What the pop-up shows before a write-off, or before its undo. */
	async checks(id: string, mayPost = false): Promise<PurchaseReturnWriteOffChecks> {
		const { doc, entry } = await this.load(id);
		const on = this.support.today();
		const { valueINR, inputTaxINR } =
			doc.writeOff ??
			keptOutWriteOffPosting(
				this.figured(doc, entry, await this.returns.forEntry(entry.id)),
				entry.itcClaimable,
				doc.reason,
			);
		const open = await this.booksOpen(doc, on, inputTaxINR, mayPost);
		const held = doc.writeOff ? await this.ledger.undoHold(keptOutWriteOffKeys(doc.id, doc.writeOff.id), on) : null;
		const booksOpen = open && !held;
		return {
			on,
			booksOpen,
			valueINR,
			inputTaxINR,
			entries: doc.writeOff?.voucherNumbers ?? [],
			allowed: booksOpen && entry.status === 'posted' && (!!doc.writeOff || canWriteOffKeptOut(doc)),
		};
	}

	async writeOff(
		id: string,
		write: PurchaseReturnWriteOffWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<PurchaseReturn> {
		const actor = principal?.userId ?? null;
		const mayPost = mayPostWhenClosed(principal);
		const { doc: drafted, entry } = await this.load(id);
		if (!canWriteOffKeptOut(drafted))
			throw refuse(
				drafted.writeOff ? 'return_already_written_off' : 'return_write_off_not_allowed',
				drafted.writeOff
					? 'This return is already written off.'
					: 'Only a return made by a goods check, and not sent, can be written off here.',
			);
		if (entry.status !== 'posted')
			throw refuse(
				'return_entry_not_posted',
				'Its purchase entry is not posted, so there is no cost to write off.',
			);
		// A sent claim that was cancelled left its missing pieces free to claim again: claimed twice, they are not a loss.
		const returned = await this.returns.forEntry(entry.id);
		const taken = claimedBesides(drafted, returned, entry.lines);
		if (taken)
			throw refuse(
				'return_claimed_again',
				`The missing pieces of ${taken} are on another claim to the supplier, so they are not a loss.`,
				null,
				{ sku: taken },
			);
		const on = this.support.today();
		const doc = this.figured(drafted, entry, returned);
		const { valueINR, inputTaxINR } = keptOutWriteOffPosting(doc, entry.itcClaimable, doc.reason);
		if (!(await this.booksOpen(doc, on, inputTaxINR, mayPost))) throw refuse('return_books_locked', BOOKS_LOCKED);
		const name = await this.support.nameOf(actor);
		const at = new Date().toISOString();
		const writeOffId = `prw_${randomUUID()}`;
		return this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const voucherNumbers = await this.books.keptOutWrittenOff(
					{ ...doc, writeOff: { id: writeOffId, on } },
					entry.itcClaimable,
					context,
					actor,
					mayPost,
				);
				const next: PurchaseReturn = {
					...doc,
					status: 'cancelled',
					writeOff: {
						id: writeOffId,
						on,
						reason: write.reason,
						at,
						by: actor,
						byName: name,
						valueINR,
						inputTaxINR,
						voucherNumbers,
					},
					updatedAt: at,
					updatedBy: actor,
				};
				const version = await this.returns.save(next, write.version, context);
				await this.entries.save({ ...entry, updatedAt: at }, entry.version, context);
				await this.support.record(
					{
						actor,
						action: 'purchase.return.write_off',
						entityType: 'purchase_return',
						entityId: doc.id,
						text: `${name} wrote off ${formatRupees(valueINR)} from ${doc.purchaseEntryNumber ?? 'the bill'}, not taken back by ${doc.supplierName}: ${write.reason}${inputTaxINR ? ` Input tax ${formatRupees(inputTaxINR)} taken back.` : ''} No stock moved.`,
						facts: { valueINR, inputTaxINR, voucherNumbers },
					},
					context,
				);
				return { ...next, version };
			}),
		);
	}

	async undo(
		id: string,
		write: PurchaseReturnWriteOffWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<PurchaseReturn> {
		const actor = principal?.userId ?? null;
		const mayPost = mayPostWhenClosed(principal);
		const { doc, entry } = await this.load(id);
		const written = doc.writeOff;
		if (!written) throw refuse('return_not_written_off', 'This return is not written off.');
		const on = this.support.today();
		const keys = keptOutWriteOffKeys(doc.id, written.id);
		const held = await this.ledger.undoHold(keys, on);
		if (held) throw refuse(held, HELD[held] as string);
		if (!(await this.booksOpen(doc, on, written.inputTaxINR, mayPost)))
			throw refuse('return_books_locked', BOOKS_LOCKED);
		const name = await this.support.nameOf(actor);
		const at = new Date().toISOString();
		return this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				await this.ledger.undoByKeys(keys, { on, reason: write.reason }, context, actor, mayPost);
				const next: PurchaseReturn = {
					...doc,
					status: statusBeforeWriteOff(doc),
					writeOff: null,
					updatedAt: at,
					updatedBy: actor,
				};
				const version = await this.returns.save(next, write.version, context);
				await this.entries.save({ ...entry, updatedAt: at }, entry.version, context);
				await this.support.record(
					{
						actor,
						action: 'purchase.return.write_off_undo',
						entityType: 'purchase_return',
						entityId: doc.id,
						text: `${name} undid the write-off of ${formatRupees(written.valueINR)} from ${doc.purchaseEntryNumber ?? 'the bill'}: ${write.reason}`,
						facts: { voucherNumbers: written.voucherNumbers },
					},
					context,
				);
				return { ...next, version };
			}),
		);
	}
}
