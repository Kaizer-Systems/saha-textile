import { BadRequestException, ConflictException, Inject, Injectable, Module } from '@nestjs/common';
import {
	type BillKeyHolder,
	type BillKeyRow,
	BillSeenBeforeError,
	type MediaAssetRepository,
	type SupplierBillRegisterPort,
	type SupplierPaper,
	type SupplierRepository,
	type TransactionContext,
	billPhotoKeys,
	supplierPaperKeys,
} from '@saha-textile/core-domain';

import { MEDIA_ASSET_REPOSITORY, SUPPLIER_BILL_REGISTER, SUPPLIER_REPOSITORY } from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';

/** The refusal's code; the holder travels in the message and the params, for the screen's own words. */
export const BILL_SEEN_BEFORE = 'bill_seen_before';
/** The refusal of a save that met another save of the same paper at the same moment, the other since let go. */
export const BILL_SEEN_MEANWHILE = 'bill_seen_meanwhile';

/** The page a holder is opened on: its own, or its parent's when it sits on another document. */
const pageOf = (holder: BillKeyHolder): string => holder.parentId ?? holder.id;

/**
 * "This supplier paper is already in the books", naming the document that holds it. The message carries what the
 * screen needs for its own words (`bill_seen_before:<paper|photo>:<holder kind>[:draft]:<number>`), the sentence is
 * the English reading, and the holder's page id travels as the issue's target, as a duplicate purchase bill's does.
 */
export function billSeenRefusal(row: BillKeyRow): BadRequestException {
	const by = row.key.startsWith('photo|') ? 'photo' : 'paper';
	const { holder } = row;
	const names: Record<BillKeyHolder['kind'], string> = {
		purchaseEntry: 'purchase entry',
		expenseBill: 'expense bill',
		expenseBillCreditNote: "supplier's credit note",
		feeInvoice: 'fee invoice',
		pettyExpense: 'petty cash expense',
		expenseClaim: 'expense claim',
		supplierNote: "supplier's note",
		partyOpening: 'opening bill',
	};
	const where = holder.number
		? `${names[holder.kind]} ${holder.number}`
		: `a draft ${names[holder.kind]} (bill ${holder.paperNumber})`;
	const detail =
		by === 'photo'
			? `This bill photo is already used on ${where}.`
			: `This supplier bill is already in the books: ${where}.`;
	const message = [
		BILL_SEEN_BEFORE,
		by,
		holder.kind,
		...(holder.number ? [] : ['draft']),
		holder.number ?? holder.paperNumber,
	].join(':');
	return new BadRequestException({
		message,
		issues: [
			{
				path: [BILL_SEEN_BEFORE, pageOf(holder)],
				message,
				code: BILL_SEEN_BEFORE,
				params: { by, kind: holder.kind, number: holder.number ?? holder.paperNumber, detail },
			},
		],
	});
}

/**
 * The API's one door to the register of supplier papers (core `bill-register.ts`; audit A-28, A-68, MC-03). Every
 * service that books a supplier's paper works its keys out here (the GST financial year comes from RS-YEARS as the
 * company has it installed, read through the numbering service, never from the database adapter), checks them before
 * its transaction so the usual refusal comes in words, and claims them inside the transaction that saves the document,
 * where the unique index decides between two saves at once.
 */
@Injectable()
export class BillRegister {
	constructor(
		@Inject(SUPPLIER_BILL_REGISTER) private readonly register: SupplierBillRegisterPort,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'years'>,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly media: Pick<MediaAssetRepository, 'findManyByIds'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findByGstin'>,
	) {}

	/**
	 * The keys a supplier's paper claims, by its own date's GST financial year. Read before any transaction. A paper
	 * that carries only a GSTIN (a GST bill paid from petty cash) also claims under our record of the party holding
	 * that GSTIN, so it meets the same bill entered against the supplier by name.
	 */
	async paperKeys(paper: SupplierPaper): Promise<string[]> {
		const supplierId =
			paper.supplierId ??
			(paper.supplierGstin ? ((await this.suppliers.findByGstin(paper.supplierGstin))?.id ?? null) : null);
		return supplierPaperKeys({ ...paper, supplierId }, await this.numbers.years());
	}

	/** The keys a bill's photo claims (none without a photo, or when the library no longer has the file). */
	async photoKeys(mediaId: string | null | undefined): Promise<string[]> {
		if (!mediaId) return [];
		const [asset] = await this.media.findManyByIds([mediaId]);
		return asset ? billPhotoKeys({ id: asset.id, sha256: asset.sha256 ?? null }) : [];
	}

	/** Before the transaction: refused in words when another document holds one of the keys. */
	async refuseIfSeen(keys: readonly string[], own: Pick<BillKeyHolder, 'kind' | 'id'> | null): Promise<void> {
		const other = await this.register.heldByAnother(keys, own);
		if (other) throw billSeenRefusal(other);
	}

	/** In the document's transaction: these are the keys it holds from now (others it held are freed). */
	hold(holder: BillKeyHolder, keys: readonly string[], context: TransactionContext, now = new Date()): Promise<void> {
		return this.register.hold(holder, keys, now.toISOString(), context);
	}

	/** In the transaction of the holder's cancel, void, undo, reject or delete. */
	release(holder: Pick<BillKeyHolder, 'kind' | 'id'>, context?: TransactionContext): Promise<void> {
		return this.register.release(holder, context);
	}

	/**
	 * The index's own refusal of a key another document took between the check and the write (two people, two API
	 * copies), turned into the same refusal in words: called from the catch of the work that saved the document, whose
	 * transaction has by then ended with nothing written. Any other error is left for the caller.
	 */
	async explain(error: unknown, own: Pick<BillKeyHolder, 'kind' | 'id'> | null): Promise<void> {
		if (!(error instanceof BillSeenBeforeError)) return;
		await this.refuseIfSeen(error.keys, own);
		// The other save let the paper go again before it could be named (cancelled or deleted at that same moment):
		// nothing was written, and the person is asked to look again rather than meet a server error.
		throw new ConflictException({
			message: BILL_SEEN_MEANWHILE,
			issues: [
				{
					path: [BILL_SEEN_BEFORE],
					message:
						'Another save of this supplier paper ran at the same moment. Reload and check before saving again.',
					code: BILL_SEEN_MEANWHILE,
				},
			],
		});
	}

	/** `explain` as the catch of a transaction: `.catch(register.rethrow(own))`. */
	rethrow(own: Pick<BillKeyHolder, 'kind' | 'id'> | null): (error: unknown) => Promise<never> {
		return async (error) => {
			await this.explain(error, own);
			throw error;
		};
	}

	/** Runs the work that saves a document and claims its keys, with `explain` on its failure. */
	async guarded<T>(own: Pick<BillKeyHolder, 'kind' | 'id'> | null, work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			await this.explain(error, own);
			throw error;
		}
	}
}

/** Imported by every module whose documents book a supplier's paper (purchases, expense bills, cash). */
@Module({
	imports: [OrdersSetupModule],
	providers: [BillRegister],
	exports: [BillRegister],
})
export class BillRegisterModule {}
