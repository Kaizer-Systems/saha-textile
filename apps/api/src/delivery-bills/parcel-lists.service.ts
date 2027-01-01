import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { BillParcelsImport, FileImport, FileImportTrouble, FileImportView } from '@saha-textile/contracts';
import {
	enterState,
	PARCEL_LIST,
	parcelsBasis,
	type AuditLogRepository,
	type BillParcelRowRepository,
	type BillParcelsRepository,
	type FileImportRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { FileImportsService } from '../file-imports/file-imports.service';
import {
	AUDIT_LOG_REPOSITORY,
	BILL_PARCEL_ROW_REPOSITORY,
	BILL_PARCELS_REPOSITORY,
	FILE_IMPORT_REPOSITORY,
} from '../infra/tokens';
import { CourierBills } from './courier-bills';
import { linkAfter, linkLine, refuse } from './parcel-link';

/** What a list had at most while its rows stood inside the bill's link: the release step gave those no import. */
const ROWS_IN_A_LINK = 5_000;
const trouble = (code: string): FileImportTrouble => ({ code, number: null, details: {} });

/**
 * DB1: a delivery partner's list of any length, brought in as a file (`docs/backend/file-imports.md`). The worker reads it,
 * matches its rows to our parcels by tracking number and writes them; here it begins, and here it counts from one moment
 * on, in the place of the list before it.
 */
@Injectable()
export class ParcelListsService implements OnModuleInit {
	constructor(
		private readonly files: FileImportsService,
		private readonly courierBills: CourierBills,
		@Inject(BILL_PARCELS_REPOSITORY) private readonly links: BillParcelsRepository,
		@Inject(BILL_PARCEL_ROW_REPOSITORY)
		private readonly rows: Pick<BillParcelRowRepository, 'dropPicked' | 'takeAway' | 'sums'>,
		@Inject(FILE_IMPORT_REPOSITORY) private readonly imports: Pick<FileImportRepository, 'find' | 'change'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	onModuleInit(): void {
		this.files.register({
			...PARCEL_LIST,
			permission: 'expense_bill.create',
			count: (file, context) => this.count(file, context),
			// The list before it is gone: another one takes its place, or the bill is kept as one sum.
			uncount: async () => trouble('bill_parcels_bring_another'),
		});
	}

	/** Begins with a partner's list for a bill, or goes on with the one under way for it. */
	async start(id: string, list: BillParcelsImport, by: string | null): Promise<FileImportView> {
		const found = await this.courierBills.find(id);
		const why = this.courierBills.whyNot(found);
		if (why) throw refuse(why);
		return this.files.start({ kind: PARCEL_LIST.kind, placeId: found.bill.id, ...list, by });
	}

	/**
	 * The last step: the bill's rows are those of this list from now on, and the parcels picked by hand that it has no row for.
	 * Refused when the bill's parcels were changed since its rows were matched: a reason given meanwhile would be lost.
	 */
	private async count(file: FileImport, context: TransactionContext): Promise<FileImportTrouble | null> {
		const now = new Date();
		const found = await this.courierBills.find(file.placeId, context);
		const why = this.courierBills.whyNot(found);
		if (why) return trouble(why);
		const before = await this.links.forBill(file.placeId, context);
		if (parcelsBasis(before) !== file.basis) return trouble('bill_parcels_changed');
		const source = { fileName: file.file.name, rowCount: Number(file.rows) };
		const change = { mode: 'itemised' as const, listId: file.id, source };
		const link = linkAfter(found.bill, before, change, file.broughtInBy, now);
		await this.links.save(link, before?.version ?? null, context);
		await this.rows.dropPicked(link.expenseBillId, file.id, context);
		await this.takeAway(before, now, context);
		await this.remember(file, link.supplierId, now, context);
		// Which of them are charged for again isn't looked for here: over a list of any length that would be no small step.
		const { rows, plain, reasons } = await this.rows.sums(link, context);
		const withReason = reasons.reduce((sum, reason) => sum + reason.rows, 0);
		const said = { rows, matchedOrRepeated: plain, withReason, importId: file.id };
		await this.audit.append(linkLine('expenseBill.parcels.upload', link, said), context);
		return null;
	}

	/** The partner's headings, for its next list. One without a name can't be found again. */
	private async remember(
		file: FileImport,
		supplierId: string,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const [tracking, amount] = ['tracking', 'amount'].map(
			(name) => file.head?.heading[Number(file.columns?.[name])],
		);
		if (tracking && amount)
			await this.links.saveColumns({ supplierId, tracking, amount, updatedAt: now.toISOString() }, context);
	}

	/** The list that counted until now no longer does. The worker takes its rows away, batch by batch. */
	async takeAway(link: { listId: string | null } | null, now: Date, context: TransactionContext): Promise<void> {
		if (!link?.listId) return;
		const list = await this.imports.find(link.listId, context);
		if (!list) {
			await this.rows.takeAway(link.listId, ROWS_IN_A_LINK, context);
			return;
		}
		const { id, state, run } = list;
		await this.imports.change(id, { state, run }, enterState(list, 'undone', now), context);
	}
}
