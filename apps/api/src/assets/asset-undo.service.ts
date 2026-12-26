import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	type OnModuleInit,
} from '@nestjs/common';
import type { AssetPurchaseUndo, DepreciationUndo, FixedAsset, JournalVoucher } from '@saha-textile/contracts';
import {
	beforeRun,
	istDay,
	type CompanyRepository,
	type FixedAssetRepository,
	type GeneralLedgerRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { yearStartMonthOf } from '../common/company-year';
import {
	COMPANY_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { carriesRun, lastRunOf, monthRun, paise, runChargesOf, stateOf } from './depreciation-runs';

const refuse = (code: string, params?: Record<string, string>) =>
	new BadRequestException(accountsRefusal(code, params));

/** The key of the purchase the register posted for an asset. */
const purchaseKey = (assetId: string) => `fixedAsset:${assetId}`;

/** What a write says when another one reached the asset or the voucher first. */
const TAKEN = new Set(['duplicate_voucher_key', 'fixed_asset_changed']);
const orChanged = (error: unknown): unknown =>
	error instanceof Error && TAKEN.has(error.message)
		? new ConflictException(accountsRefusal('fixed_asset_changed'))
		: error;

/**
 * Takes back what the asset register posted: a month's depreciation, and an asset's purchase. Each turns its voucher
 * round and puts the register back in one transaction, so the two never part; the voucher's own key and each asset's
 * version let one of two presses through. It also follows the reversal of an entry dated before the books start, made
 * on the entry's own page (V-14).
 */
@Injectable()
export class AssetUndoService implements OnModuleInit {
	constructor(
		@Inject(FIXED_ASSET_REPOSITORY) private readonly assets: Pick<FixedAssetRepository, 'get' | 'list' | 'save'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'onPosted' | 'undoHold' | 'undoByKeys' | 'dayOpenFor'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'findVoucherByKey' | 'getVoucher'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
	) {}

	onModuleInit(): void {
		this.ledger.onPosted((voucher, context) => this.followed(voucher, context));
	}

	private async terms() {
		const profile = await this.company.getProfile();
		return {
			booksStartOn: profile?.booksStartOn ?? null,
			yearStart: yearStartMonthOf(profile),
			firstMonth: profile?.assetFirstMonth,
		};
	}

	private async once<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		try {
			return await this.transactions.withTransaction(work);
		} catch (error) {
			throw orChanged(error);
		}
	}

	/**
	 * Undo this month: the latest month posted, its entry turned round on its own day (refused once that month is
	 * closed or locked, so a year's depreciation never moves to another year), and each asset it charged as it stood
	 * before. Refused when an asset was sold, scrapped or corrected since: that entry counts this month too. The month
	 * can then be posted again.
	 */
	async undoMonth(
		month: string,
		write: DepreciationUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<void> {
		const terms = await this.terms();
		if (terms.booksStartOn && month < terms.booksStartOn.slice(0, 7))
			throw refuse('depreciation_undo_before_books');
		const [run, assets] = await Promise.all([monthRun(this.books, month), this.assets.list({ cancelled: true })]);
		const charged = assets.filter((asset) => carriesRun(asset, month));
		if (!run.last || (!run.standing && !charged.length)) throw refuse('depreciation_not_posted', { month });
		const latest = assets.reduce((last, asset) => {
			const own = lastRunOf(asset);
			return own && own > last ? own : last;
		}, month);
		if (latest > month) throw refuse('depreciation_undo_latest_first', { month: latest });
		const gone = charged.filter((asset) => asset.disposal || asset.status === 'cancelled');
		if (gone.length)
			throw refuse('depreciation_undo_asset_gone', { tag: gone.map((asset) => asset.tag).join(', ') });
		const at = now.toISOString();
		let taken = 0;
		const restored = charged.map((asset) => {
			const charges = runChargesOf(asset, month, terms);
			const before =
				charges && beforeRun({ ...stateOf(asset, terms.firstMonth), charges }, month, terms.yearStart);
			if (!before) throw refuse('depreciation_undo_unknown', { tag: asset.tag });
			const { chargedPaise, ...state } = before;
			taken += chargedPaise;
			return { ...asset, ...state, updatedAt: at };
		});
		const { voucher, key } = run.last;
		// The register gives back exactly what the entry charged, or nothing is changed.
		if (taken !== voucher.lines.reduce((sum, line) => sum + line.creditPaise, 0))
			throw refuse('depreciation_undo_unknown', { tag: charged.map((asset) => asset.tag).join(', ') });
		if (run.standing) {
			const hold = await this.ledger.undoHold([key], istDay(now));
			if (hold) throw refuse(hold);
			if (!(await this.ledger.dayOpenFor(voucher.date, 'depreciation', null, mayPostWhenClosed(principal))))
				throw refuse('depreciation_undo_month_locked', { month: voucher.date.slice(0, 7) });
		}
		await this.once(async (context) => {
			if (run.standing)
				await this.ledger.undoByKeys(
					[key],
					{ on: voucher.date, reason: `Depreciation for ${month} undone: ${write.reason}` },
					context,
					principal?.userId ?? null,
					mayPostWhenClosed(principal),
				);
			for (const asset of restored) await this.assets.save(asset, asset.version, context);
		});
	}

	/**
	 * Undo its purchase: the entry that brought an asset in from here is turned round today and the asset leaves the
	 * register, kept for its history. Only while nothing stands on it. An asset that came with a bill or a purchase
	 * entry is undone there, where its input tax is.
	 */
	async undoPurchase(
		id: string,
		write: AssetPurchaseUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.assets.get(id);
		if (!current) throw new NotFoundException(accountsRefusal('fixed_asset_not_found'));
		if (current.status === 'cancelled') throw refuse('fixed_asset_cancelled');
		if (!current.acquisitionVoucherId)
			throw current.reference
				? refuse('asset_purchase_by_document', { reference: current.reference })
				: refuse('asset_purchase_in_books');
		if (current.status === 'disposed')
			throw refuse(current.disposalINR ? 'asset_purchase_sold' : 'asset_purchase_scrapped');
		const last = lastRunOf(current);
		if (last) throw refuse('asset_purchase_depreciated', { month: last });
		const { booksStartOn } = await this.terms();
		if (booksStartOn && current.putToUseOn < booksStartOn) throw refuse('asset_purchase_before_books');
		const hold = await this.ledger.undoHold([purchaseKey(id)], istDay(now));
		if (hold === 'undo_bank_matched') throw refuse('asset_purchase_bank_matched');
		if (hold === 'undo_cash_sheet_closed') throw refuse('asset_purchase_cash_closed');
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		return this.once(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				[purchaseKey(id)],
				{ on: istDay(now), reason: `Purchase of ${current.tag} undone: ${write.reason}` },
				context,
				by,
				mayPostWhenClosed(principal),
			);
			return this.assets.save(
				{
					...current,
					status: 'cancelled',
					cancellation: {
						kind: 'purchase_undone',
						on: reversal?.date ?? istDay(now),
						reason: write.reason,
						voucherId: reversal?.id ?? null,
						ledgerId: null,
						by,
						at: now.toISOString(),
					},
					updatedAt: now.toISOString(),
				},
				write.version,
				context,
			);
		});
	}

	/**
	 * V-14: an entry of the register dated before the books start, reversed because the opening balances hold it. In the
	 * reversal's own transaction, a month's depreciation becomes the earlier books' on each asset it charged, and a
	 * purchase leaves the asset "already in the books". What the asset has taken in all stays the same. An asset whose
	 * figure for the month can't be known holds the reversal.
	 */
	private async followed(reversal: JournalVoucher, context: TransactionContext): Promise<void> {
		const type = reversal.source?.type;
		if (!reversal.reversalOfId || (type !== 'depreciation' && type !== 'fixedAsset')) return;
		const [original, terms] = await Promise.all([this.books.getVoucher(reversal.reversalOfId), this.terms()]);
		if (!original || !terms.booksStartOn || original.date >= terms.booksStartOn) return;
		const save = async (asset: FixedAsset) => {
			try {
				await this.assets.save({ ...asset, updatedAt: reversal.createdAt }, asset.version, context);
			} catch (error) {
				throw orChanged(error);
			}
		};
		const id = original.source?.id ?? '';
		if (type === 'fixedAsset') {
			const asset = original.idempotencyKey === purchaseKey(id) ? await this.assets.get(id, context) : null;
			if (asset) await save({ ...asset, acquisitionVoucherId: null });
			return;
		}
		for (const asset of await this.assets.list({ cancelled: true })) {
			if (!carriesRun(asset, id)) continue;
			const charges = runChargesOf(asset, id, terms);
			if (!charges) throw refuse('depreciation_undo_unknown', { tag: asset.tag });
			await save(earlierBooks(asset, charges, id));
		}
	}
}

/** The asset with a month's run counted among the earlier books' depreciation; a disposal's "before" with it. */
function earlierBooks(asset: FixedAsset, charges: FixedAsset['charges'], month: string): FixedAsset {
	const inRun = (charge: FixedAsset['charges'][number]) => (charge.chargedIn ?? charge.month) === month;
	const moved = charges.filter(inRun).reduce((sum, charge) => sum + charge.paise, 0);
	const kept = charges.filter((charge) => !inRun(charge));
	return {
		...asset,
		depreciationBeforeBooksINR: (paise(asset.depreciationBeforeBooksINR ?? 0) + moved) / 100,
		...(asset.disposal
			? { disposal: { ...asset.disposal, before: { ...asset.disposal.before, charges: kept } } }
			: { charges: kept }),
	};
}
