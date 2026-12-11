import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	FixedAssetWrite,
	type AssetDisposal,
	type AssetLedgerTie,
	type AssetMethodCheck,
	type ChartOfAccounts,
	type DepreciationRow,
	type DepreciationRun,
	type FixedAsset,
	type FixedAssetEdit,
} from '@saha-textile/contracts';
import {
	assetRulesOn,
	depreciationThrough,
	istDay,
	monthlyDepreciation,
	yearOfMonth,
	yearOpeningFor,
	resolveRole,
	type CompanyRepository,
	type FixedAssetRepository,
	type GeneralLedgerRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	COMPANY_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);
const previousMonth = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};
const monthEnd = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** V-14: the first month these books depreciate an asset: its first month of use, never before the books start. */
const firstMonth = (putToUseOn: string, booksStartOn: string | null) => {
	const used = putToUseOn.slice(0, 7);
	const start = booksStartOn?.slice(0, 7) ?? used;
	return start > used ? start : used;
};

/** "2026-04-01" → "2026-03-31". */
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Whether a group is Fixed assets or sits within it (by the chart's system key, never a name). */
const underFixedAssets = (chart: Pick<ChartOfAccounts, 'groups'>) => {
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const under = (groupId: string | null | undefined): boolean => {
		const group = groupId ? groups.get(groupId) : undefined;
		return !!group && (group.systemKey === 'fixed_assets' || under(group.parentId));
	};
	return under;
};

/** An asset due for a month: its row, and the year opening its written-down value worked from (A-23). */
interface DueRow {
	asset: FixedAsset;
	row: DepreciationRow;
	yearOpening: { year: string; paise: number };
}

/** The ledger each kind of asset sits in, under Fixed assets, as the chart names it. */
export const ASSET_LEDGER_NAMES: Readonly<Record<string, string>> = {
	furniture: 'Furniture and fittings',
	computers: 'Computers',
	office_equipment: 'Office equipment',
	electrical: 'Electrical fittings',
	plant: 'Plant and machinery',
	vehicles: 'Vehicles',
	buildings: 'Buildings',
	software: 'Software',
};
export const ACCUMULATED_LEDGER_NAME = 'Accumulated depreciation';

/**
 * Fixed assets (accounts brief R1–R4). Each asset sits in its kind's ledger under Fixed assets; adding one either finds
 * its purchase already in the books or posts Asset Dr against the ledger it was paid from. Each month's depreciation is
 * posted once, as one journal: Depreciation Dr, Accumulated depreciation (under Fixed assets) Cr, per location; months
 * go in order.
 */
@Injectable()
export class AssetsService {
	constructor(
		@Inject(FIXED_ASSET_REPOSITORY) private readonly assets: FixedAssetRepository,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'chart' | 'addLedger' | 'post' | 'balancesAtLocations'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'findVoucherByKey'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** V-14: the company's books start, before which nothing is depreciated; last so older callers keep working. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
	) {}

	/** The day the company's books start (Settings › Company), when set. */
	private async booksStart(): Promise<string | null> {
		const profile = this.company ? await this.company.getProfile() : null;
		return profile?.booksStartOn ?? null;
	}

	list(): Promise<FixedAsset[]> {
		return this.assets.list();
	}

	async get(id: string): Promise<FixedAsset> {
		const asset = await this.assets.get(id);
		if (!asset) throw new NotFoundException(accountsRefusal('fixed_asset_not_found'));
		return asset;
	}

	/** Revision 10, H5: the ledger an asset of a kind sits in, made when the chart doesn't have it yet. */
	async assetLedgerFor(categoryKey: string, by: string | null): Promise<string> {
		const name = ASSET_LEDGER_NAMES[categoryKey];
		if (!name) throw refuse('asset_category_unknown');
		return this.ledgerUnderFixedAssets(name, by);
	}

	/**
	 * H5: an asset line of a posted expense bill added to the register: its purchase is already in the books (the bill),
	 * with its kind's Schedule II life, tax rate and the suggested residual.
	 */
	async fromBill(
		input: {
			name: string;
			categoryKey: string;
			locationId: string;
			costINR: number;
			putToUseOn: string;
			inputGst: 'claimed' | 'blocked';
			reference: string;
		},
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		// The presets in force on the day it was put to use (dated rule data).
		const rules = assetRulesOn(input.putToUseOn);
		const preset = rules.categories.find((c) => c.key === input.categoryKey);
		if (!preset) throw refuse('asset_category_unknown');
		return this.create(
			FixedAssetWrite.parse({
				...input,
				method: 'slm',
				lifeMonths: preset.lifeYears * 12,
				residualINR: Math.round(input.costINR * rules.residualPercent) / 100,
				run: 'monthly',
				taxRatePct: preset.taxRatePct,
				acquisition: { kind: 'books' },
			}),
			principal,
			now,
		);
	}

	/** F-06: a ledger the person named, refused unless it sits under Fixed assets (or a group within it). */
	private async fixedAssetLedger(id: string): Promise<string> {
		const chart = await this.ledger.chart();
		if (!underFixedAssets(chart)(chart.ledgers.find((l) => l.id === id)?.groupId))
			throw refuse('asset_ledger_not_fixed_assets');
		return id;
	}

	/**
	 * V-14 (opening check), F-06: the register tied to the books on a day. Each ledger under Fixed assets against the
	 * cost of the assets filed in it (a sold asset stays while its sale posts nothing, audit 2 A-18), so a wrong ledger
	 * or an opening import in another ledger shows as a difference; and the depreciation taken against the accumulated
	 * depreciation ledger on the books' eve (the earlier books' depreciation) or from the last month posted onwards.
	 */
	async ledgerTie(
		on: string | undefined,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AssetLedgerTie> {
		const day = on ?? istDay(now);
		const [chart, assets, booksStartOn] = await Promise.all([
			this.ledger.chart(),
			this.assets.list(),
			this.booksStart(),
		]);
		const balances = await this.ledger.balancesAtLocations(day, principal, []);
		const under = underFixedAssets(chart);
		const fixed = chart.ledgers.filter((l) => under(l.groupId));
		const accumulated = fixed.find((l) => l.name === ACCUMULATED_LEDGER_NAME) ?? null;
		const standing = assets.filter((a) => a.putToUseOn <= day);
		const ids = [
			...new Set(
				[...fixed.map((l) => l.id), ...standing.map((a) => a.assetLedgerId)].filter(
					(id) => id !== accumulated?.id,
				),
			),
		];
		const ledgers = ids.map((ledgerId) => {
			const filed = standing.filter((a) => a.assetLedgerId === ledgerId);
			const registerPaise = filed.reduce((sum, a) => sum + paise(a.costINR), 0);
			const booksPaise = balances[ledgerId] ?? 0;
			return {
				ledgerId,
				name: chart.ledgers.find((l) => l.id === ledgerId)?.name ?? ledgerId,
				assets: filed.length,
				registerPaise,
				booksPaise,
				differencePaise: booksPaise - registerPaise,
			};
		});
		const eve = booksStartOn ? dayBefore(booksStartOn) : null;
		const through = assets.reduce<string | null>(
			(last, a) => (a.depreciatedThrough && (!last || a.depreciatedThrough > last) ? a.depreciatedThrough : last),
			null,
		);
		const knownFrom = through ? monthEnd(through) : eve;
		let registerPaise: number | null = null;
		if (eve !== null && day === eve)
			registerPaise = standing.reduce((sum, a) => sum + paise(a.depreciationBeforeBooksINR ?? 0), 0);
		else if (knownFrom === null || day >= knownFrom)
			registerPaise = standing.reduce((sum, a) => sum + a.accumulatedPaise, 0);
		const booksPaise = accumulated ? 0 - (balances[accumulated.id] ?? 0) : 0;
		return {
			on: day,
			ledgers,
			accumulated:
				registerPaise === null
					? null
					: {
							ledgerId: accumulated?.id ?? null,
							registerPaise,
							booksPaise,
							differencePaise: booksPaise - registerPaise,
						},
		};
	}

	/**
	 * A-23: each asset whose depreciation taken in these books (from its first month in them, after the earlier books'
	 * figure) differs from what its method charges for the same months; the accountant posts the difference once, on
	 * purpose, after the CA's word. Nothing is re-posted here.
	 */
	async methodCheck(): Promise<AssetMethodCheck> {
		const booksStartOn = await this.booksStart();
		const rows: AssetMethodCheck['rows'] = [];
		for (const asset of await this.assets.list()) {
			const fromMonth = firstMonth(asset.putToUseOn, booksStartOn);
			const throughMonth = asset.depreciatedThrough;
			if (!throughMonth || throughMonth < fromMonth) continue;
			const earlier = paise(asset.depreciationBeforeBooksINR ?? 0);
			const byMethodPaise = depreciationThrough(
				{
					costPaise: paise(asset.costINR),
					residualPaise: paise(asset.residualINR),
					putToUseOn: asset.putToUseOn,
					method: asset.method,
					lifeMonths: asset.lifeMonths,
					accumulatedPaise: earlier,
					disposedOn: asset.disposedOn,
				},
				fromMonth,
				throughMonth,
			);
			const takenPaise = asset.accumulatedPaise - earlier;
			if (byMethodPaise === takenPaise) continue;
			rows.push({
				assetId: asset.id,
				tag: asset.tag,
				name: asset.name,
				method: asset.method,
				fromMonth,
				throughMonth,
				takenPaise,
				byMethodPaise,
				differencePaise: byMethodPaise - takenPaise,
			});
		}
		return { rows };
	}

	/**
	 * V-14 (CA round 4 K1.1 a): an asset used before the books start keeps its original cost and date, with what the
	 * earlier books charged up to their eve; that much is taken, and these books go on from their first month. Only such
	 * an asset carries earlier depreciation, never more than its cost less its residual value.
	 */
	private earlier(
		asset: Pick<FixedAssetWrite, 'putToUseOn' | 'costINR' | 'residualINR'>,
		amountINR: number,
		booksStartOn: string | null,
	): { accumulatedPaise: number; depreciatedThrough: string | null; yearOpening: null } {
		// DT-03: the earlier books end on the books' eve, so without a books start there is no "earlier".
		if (amountINR && booksStartOn === null) throw refuse('books_start_not_set');
		const before = booksStartOn !== null && asset.putToUseOn < booksStartOn;
		if (amountINR && !before) throw refuse('asset_earlier_depreciation_after_books');
		if (paise(amountINR) > paise(asset.costINR) - paise(asset.residualINR))
			throw refuse('asset_earlier_depreciation_above_cost');
		return {
			accumulatedPaise: paise(amountINR),
			depreciatedThrough: before ? previousMonth((booksStartOn as string).slice(0, 7)) : null,
			yearOpening: null,
		};
	}

	/** A ledger by name under Fixed assets, made when the chart doesn't have it yet. */
	private async ledgerUnderFixedAssets(name: string, by: string | null): Promise<string> {
		const chart = await this.ledger.chart();
		const group = chart.groups.find((g) => g.systemKey === 'fixed_assets');
		if (!group) throw refuse('books_not_set_up');
		const found = chart.ledgers.find((l) => l.groupId === group.id && l.name === name);
		if (found) return found.id;
		return (await this.ledger.addLedger({ name, groupId: group.id, active: true, expectedUpdatedAt: null }, by)).id;
	}

	private check(write: Pick<FixedAssetWrite, 'categoryKey' | 'residualINR'>, costINR: number, putToUseOn: string) {
		if (!assetRulesOn(putToUseOn).categories.some((c) => c.key === write.categoryKey))
			throw refuse('asset_category_unknown');
		if (write.residualINR > costINR) throw refuse('asset_residual_above_cost');
	}

	/** R2 Save asset: its tag, its ledger, and its purchase posted when it isn't in the books yet. */
	async create(write: FixedAssetWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		this.check(write, write.costINR, write.putToUseOn);
		const booksStartOn = await this.booksStart();
		const opening = this.earlier(write, write.depreciationBeforeBooksINR ?? 0, booksStartOn);
		// V-14: an asset used before the books start is in their opening balances; its purchase is never posted again.
		if (write.acquisition.kind === 'post' && opening.depreciatedThrough) throw refuse('asset_post_before_books');
		const by = principal?.userId ?? null;
		const assetLedgerId =
			write.acquisition.kind === 'books' && write.acquisition.ledgerId
				? await this.fixedAssetLedger(write.acquisition.ledgerId)
				: await this.ledgerUnderFixedAssets(
						// check() let only a known category through, and every category has its ledger name.
						ASSET_LEDGER_NAMES[write.categoryKey] as string,
						by,
					);
		const id = `fa_${randomUUID()}`;
		const tag = `FA-${String((await this.assets.count()) + 1).padStart(4, '0')}`;
		const { acquisition, ...fields } = write;
		return this.transactions.withTransaction(async (context) => {
			const voucher =
				acquisition.kind === 'post'
					? await this.ledger.post(
							{
								kind: 'journal',
								date: write.putToUseOn,
								narration: `Fixed asset ${tag} · ${write.name}`,
								source: { type: 'fixedAsset', id, number: tag },
								idempotencyKey: `fixedAsset:${id}`,
								lines: [
									{
										ledger: { id: assetLedgerId },
										locationId: write.locationId,
										debitPaise: paise(write.costINR),
									},
									{
										ledger: { id: acquisition.ledgerId },
										locationId: write.locationId,
										creditPaise: paise(write.costINR),
									},
								],
							},
							context,
							by,
						)
					: null;
			const asset: FixedAsset = {
				...fields,
				id,
				tag,
				status: 'active',
				disposedOn: null,
				disposalINR: null,
				...opening,
				assetLedgerId,
				acquisitionVoucherId: voucher?.id ?? null,
				createdBy: by,
				createdAt: now.toISOString(),
				updatedAt: now.toISOString(),
				version: 0,
			};
			try {
				await this.assets.insert(asset, context);
			} catch (error) {
				if (error instanceof Error && error.message === 'fixed_asset_tag_taken')
					throw new ConflictException(accountsRefusal('fixed_asset_changed'));
				throw error;
			}
			return asset;
		});
	}

	private async save(asset: FixedAsset, version: number) {
		try {
			return await this.assets.save(asset, version);
		} catch (error) {
			if (error instanceof Error && error.message === 'fixed_asset_changed')
				throw new ConflictException(accountsRefusal('fixed_asset_changed'));
			throw error;
		}
	}

	/**
	 * R4 Edit: the asset's details and its depreciation settings for the months still to come; V-14 its earlier books'
	 * depreciation while these books have charged it nothing; F-06 the ledger that holds an asset already in the books.
	 */
	async update(id: string, edit: FixedAssetEdit, now = new Date()): Promise<FixedAsset> {
		const current = await this.get(id);
		if (current.status === 'disposed') throw refuse('fixed_asset_disposed');
		const { version, depreciationBeforeBooksINR, assetLedgerId, ...fields } = edit;
		this.check(fields, current.costINR, current.putToUseOn);
		const next: FixedAsset = { ...current, ...fields, updatedAt: now.toISOString() };
		const earlierINR = current.depreciationBeforeBooksINR ?? 0;
		if (depreciationBeforeBooksINR !== undefined && depreciationBeforeBooksINR !== earlierINR) {
			// Changed only while these books have charged it nothing: all it has taken is the earlier books'.
			if (current.accumulatedPaise !== paise(earlierINR)) throw refuse('asset_depreciation_posted');
			Object.assign(next, this.earlier(next, depreciationBeforeBooksINR, await this.booksStart()), {
				depreciationBeforeBooksINR,
			});
		}
		if (assetLedgerId !== undefined && assetLedgerId !== current.assetLedgerId) {
			// A purchase posted from the register sits in the ledger it was posted to.
			if (current.acquisitionVoucherId) throw refuse('asset_ledger_posted');
			next.assetLedgerId = await this.fixedAssetLedger(assetLedgerId);
		}
		return this.save(next, version);
	}

	/** R4 Dispose: depreciation stops after the month it goes; the sale itself is posted as a voucher. */
	async dispose(id: string, write: AssetDisposal, now = new Date()): Promise<FixedAsset> {
		const current = await this.get(id);
		if (current.status === 'disposed') throw refuse('fixed_asset_disposed');
		if (write.on < current.putToUseOn) throw refuse('fixed_asset_disposed_before_use');
		return this.save(
			{
				...current,
				status: 'disposed',
				disposedOn: write.on,
				disposalINR: write.proceedsINR,
				updatedAt: now.toISOString(),
			},
			write.version,
		);
	}

	/** Each asset's depreciation for the month, skipping ones already depreciated for it. */
	private async rows(month: string): Promise<DueRow[]> {
		const out: DueRow[] = [];
		for (const asset of await this.assets.list()) {
			if (asset.depreciatedThrough && asset.depreciatedThrough >= month) continue;
			// A-23: written-down value works from the book value its financial year started from.
			const yearOpening = {
				year: yearOfMonth(month),
				paise: yearOpeningFor({ ...asset, costPaise: paise(asset.costINR) }, month),
			};
			const amount = monthlyDepreciation(
				{
					costPaise: paise(asset.costINR),
					residualPaise: paise(asset.residualINR),
					putToUseOn: asset.putToUseOn,
					method: asset.method,
					lifeMonths: asset.lifeMonths,
					accumulatedPaise: asset.accumulatedPaise,
					disposedOn: asset.disposedOn,
					yearOpeningPaise: yearOpening.paise,
				},
				month,
			);
			if (!amount) continue;
			out.push({
				asset,
				yearOpening,
				row: {
					assetId: asset.id,
					tag: asset.tag,
					name: asset.name,
					method: asset.method,
					lifeMonths: asset.lifeMonths,
					costPaise: paise(asset.costINR),
					thisMonthPaise: amount,
					bookValueAfterPaise: paise(asset.costINR) - asset.accumulatedPaise - amount,
				},
			});
		}
		return out;
	}

	/** V-14: whether a month lies before the books start, where nothing is depreciated. */
	private beforeBooks(month: string, booksStartOn: string | null): boolean {
		return booksStartOn !== null && month < booksStartOn.slice(0, 7);
	}

	/** R3 Preview: the month's depreciation, or the journal it was posted in; nothing before the books start. */
	async preview(month: string): Promise<DepreciationRun> {
		const posted = await this.books.findVoucherByKey(`depreciation:${month}`);
		const rows =
			posted || this.beforeBooks(month, await this.booksStart())
				? []
				: (await this.rows(month)).map((r) => r.row);
		return {
			month,
			rows,
			totalPaise: rows.reduce((sum, r) => sum + r.thisMonthPaise, 0),
			voucherId: posted?.id ?? null,
		};
	}

	/**
	 * R3 Post: once per month, months in order from the first month each asset is in these books (V-14: never a month
	 * before the books start); each asset keeps what it has taken.
	 */
	async post(
		month: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<DepreciationRun> {
		const booksStartOn = await this.booksStart();
		if (this.beforeBooks(month, booksStartOn)) throw refuse('depreciation_before_books');
		if (await this.books.findVoucherByKey(`depreciation:${month}`)) throw refuse('depreciation_posted');
		const rows = await this.rows(month);
		if (!rows.length) throw refuse('depreciation_nothing');
		const before = previousMonth(month);
		const behind = rows.find(
			({ asset }) =>
				(asset.depreciatedThrough ?? previousMonth(firstMonth(asset.putToUseOn, booksStartOn))) < before,
		);
		if (behind) throw refuse('depreciation_earlier_month_first');
		const chart = await this.ledger.chart();
		let expense: string;
		try {
			expense = resolveRole(chart.ledgers, 'depreciation').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const by = principal?.userId ?? null;
		const accumulated = await this.ledgerUnderFixedAssets(ACCUMULATED_LEDGER_NAME, by);
		const byLocation = new Map<string, number>();
		for (const { asset, row } of rows)
			byLocation.set(asset.locationId, (byLocation.get(asset.locationId) ?? 0) + row.thisMonthPaise);
		const voucher = await this.transactions.withTransaction(async (context) => {
			const posted = await this.ledger.post(
				{
					kind: 'journal',
					date: monthEnd(month),
					narration: `Depreciation for ${month}`,
					source: { type: 'depreciation', id: month, number: null },
					idempotencyKey: `depreciation:${month}`,
					lines: [...byLocation.entries()].flatMap(([locationId, amount]) => [
						{ ledger: { id: expense }, locationId, debitPaise: amount },
						{ ledger: { id: accumulated }, locationId, creditPaise: amount },
					]),
				},
				context,
				by,
			);
			for (const { asset, row, yearOpening } of rows)
				await this.assets.save(
					{
						...asset,
						accumulatedPaise: asset.accumulatedPaise + row.thisMonthPaise,
						depreciatedThrough: month,
						yearOpening,
						updatedAt: now.toISOString(),
					},
					asset.version,
					context,
				);
			return posted;
		});
		return {
			month,
			rows: rows.map((r) => r.row),
			totalPaise: rows.reduce((sum, r) => sum + r.row.thisMonthPaise, 0),
			voucherId: voucher.id,
		};
	}
}
