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
	type DateStamp,
	type FixedAssetCreate,
	FixedAssetWrite,
	type AssetCorrection,
	type AssetDisposal,
	type AssetDisposalEntry,
	type AssetDisposalFigures,
	type AssetDisposalJournalled,
	type AssetDisposalUndo,
	type AssetLedgerTie,
	type AssetMethodCheck,
	type AssetSaleNoteWrite,
	type AssetSaleTakenBack,
	type AssetFirstMonthChoice,
	type ChartOfAccounts,
	type DepreciationRow,
	type DepreciationRun,
	type FixedAsset,
	type FixedAssetEdit,
} from '@saha-textile/contracts';
import {
	ACCUMULATED_DEPRECIATION,
	annualFiledOn,
	ASSET_SALE_RESULT,
	assetRulesOn,
	chargedByRun,
	chargeMonths,
	correctionKey,
	correctionLines,
	creditNoteDeadline,
	dayBefore,
	depreciationToDay,
	disposalFigures,
	disposalKey,
	disposalLines,
	financialYear,
	FIXED_ASSET_LEDGERS,
	FIXED_ASSETS_GROUP,
	istDay,
	mistakenAssetLedgers,
	monthEnd,
	monthPlus,
	monthsBehind,
	monthsFrom,
	rateNotInForce,
	rateNotInForceWords,
	resolveRole,
	rolesOf,
	saleNoteKey,
	saleNoteLines,
	termsOn,
	type AssetPostingLine,
	type AssetToDispose,
	type CompanyRepository,
	type DisposalDepreciation,
	type FixedAssetRepository,
	type GeneralLedgerRepository,
	type GstReturnRepository,
	type MonthCharge,
	type TransactionContext,
	type TransactionManagerPort,
	type YearOpening,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { payingChart } from '../cash/cash-books';
import { CashPayments } from '../cash/cash-payments';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { BooksViewDays } from '../date-rules/books-view-days';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { inUseFacts, soldFacts } from '../date-rules/records-books';
import { AssetSales } from '../gst/asset-sales';
import { gstLaw } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import {
	COMPANY_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { refuseOthersCashBox } from '../returns/refund-cash-box';
import {
	carriesRun,
	chargedInBooks,
	firstMonthInBooks,
	lacksEarlier,
	monthRun,
	nextMonth,
	paise,
	stateOf,
} from './depreciation-runs';

const refuse = (code: string, params?: Record<string, string>) =>
	new BadRequestException(accountsRefusal(code, params));
const previousMonth = (month: string) => monthPlus(month, -1);

/** Whether a group is Fixed assets or sits within it (by the chart's system key, never a name). */
const underFixedAssets = (chart: Pick<ChartOfAccounts, 'groups'>) => {
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const under = (groupId: string | null | undefined): boolean => {
		const group = groupId ? groups.get(groupId) : undefined;
		return !!group && (group.systemKey === 'fixed_assets' || under(group.parentId));
	};
	return under;
};

/** An asset due for a month: its row, each month the row charges, and the year opening it worked from. */
interface DueRow {
	asset: FixedAsset;
	row: DepreciationRow;
	charges: MonthCharge[];
	yearOpening: YearOpening | null;
}

/** What a disposal will post, worked out before anything is written. */
interface DisposalPlan {
	/** The day typed and how late, for Accounts › Keyed late. */
	stamp: DateStamp | null;
	depreciation: DisposalDepreciation;
	figures: AssetDisposalFigures;
	/** The registration its GST is reported under; null without GST. */
	gstRegistrationId: string | null;
	lines: (accumulatedLedgerId: string) => AssetPostingLine[];
}

/** The method has no rate for an asset with no residual value (a written-down-value asset saved before it was refused). */
const lacksResidual = (asset: Pick<FixedAsset, 'method' | 'residualINR'>) =>
	asset.method === 'wdv' && asset.residualINR <= 0;

/** The day an asset left the books: its disposal's day there, or the day it was taken out of the register. */
const goneOn = (asset: FixedAsset): string | null => asset.disposal?.bookedOn ?? asset.cancellation?.on ?? null;

/**
 * Fixed assets (accounts brief R1–R4). Each asset sits in its kind's ledger under Fixed assets; adding one either finds
 * its purchase already in the books or posts Asset Dr against the ledger it was paid from. Each month's depreciation is
 * posted once, as one journal: Depreciation Dr, Accumulated depreciation (under Fixed assets) Cr, per location; months
 * go in order. A month, or a purchase posted here, is taken back by `AssetUndoService`.
 */
/** How many tags a new asset tries when others are being added at the same moment. */
const TAG_ATTEMPTS = 5;

const tagTaken = (error: unknown): boolean => error instanceof Error && error.message === 'fixed_asset_tag_taken';

/** A new asset judged and complete but for its tag, which it gets as it is saved. */
export interface NewAsset {
	id: string;
	write: FixedAssetWrite;
	opening: { accumulatedPaise: number; depreciatedThrough: string | null };
	assetLedgerId: string;
	by: string | null;
	/** A-22: the signed-in person may post into a month closed for staff. */
	mayPost: boolean;
}

@Injectable()
export class AssetsService {
	constructor(
		@Inject(FIXED_ASSET_REPOSITORY) private readonly assets: FixedAssetRepository,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			'chart' | 'ensureRoleLedger' | 'post' | 'balancesAtLocations' | 'undoHold' | 'undoByKeys' | 'dayOpenFor'
		>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'findVoucherByKey' | 'listVouchers'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** V-14: the company's books start, before which nothing is depreciated; last so older callers keep working. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile' | 'getRegistration'> | null = null,
		/**
		 * The GST registration a location falls under and the GST rates in force, for the tax on an asset's sale. Not
		 * optional to the API: a missing provider stops the start. A service built by hand without them refuses a sale
		 * with GST (`asset_sale_no_gstin`), never posts one unchecked.
		 */
		@Inject(GstLocations) private readonly gstPlaces: Pick<GstLocations, 'registrationOf'> | null = null,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/** When the annual return of a sale's year was filed, which ends the time for a credit note on it. */
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'> | null = null,
		/** Whether a number typed for a sale's invoice or its credit note can stand. */
		@Inject(AssetSales) private readonly numbers: Pick<AssetSales, 'numberProblem'> | null = null,
		/** The date rules: equipment is first used, and a month is depreciated, not after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** A day only looked at: not after today, nor before the books and their oldest entry. */
		@Inject(BooksViewDays) private readonly viewed: Pick<BooksViewDays, 'check'> | null = null,
		/** R4-18: an asset is bought out of, and sold into, only a cash box of a location the person works at. */
		@Inject(CashPayments) private readonly cash: Pick<CashPayments, 'leaves'> | null = null,
	) {}

	/** The day the company's books start (Settings › Company), when set. */
	private async booksStart(): Promise<string | null> {
		const profile = this.company ? await this.company.getProfile() : null;
		return profile?.booksStartOn ?? null;
	}

	/**
	 * The company's own terms for depreciation (Settings › Company, and the first month's policy on Accounts ›
	 * Depreciation): read when a month is worked out, never copied onto an asset.
	 */
	private async terms(): Promise<{ yearStart: number; firstMonth: AssetFirstMonthChoice[] | undefined }> {
		const profile = this.company ? await this.company.getProfile() : null;
		return { yearStart: yearStartMonthOf(profile), firstMonth: profile?.assetFirstMonth };
	}

	/** The register with its history: assets taken out of it (`cancelled`) are listed too. */
	list(): Promise<FixedAsset[]> {
		return this.assets.list({ cancelled: true });
	}

	async get(id: string): Promise<FixedAsset> {
		const asset = await this.assets.get(id);
		if (!asset) throw new NotFoundException(accountsRefusal('fixed_asset_not_found'));
		return asset;
	}

	/** Revision 10, H5: the ledger an asset of a kind sits in, made when the chart doesn't have it yet. */
	async assetLedgerFor(categoryKey: string, by: string | null): Promise<string> {
		const ledger = FIXED_ASSET_LEDGERS[categoryKey];
		if (!ledger) throw refuse('asset_category_unknown');
		return this.ledgerUnderFixedAssets(ledger, by);
	}

	/**
	 * H5: an asset line of a posted expense bill added to the register: its purchase is already in the books (the bill),
	 * with its kind's Schedule II life, tax rate and the suggested residual. One put to use before the books start (an
	 * old bill entered now) first comes into any books by this bill, so the earlier ones charged nothing on it.
	 *
	 * Everything is read and checked here, before the bill's step; `addForBill` then saves it in that step.
	 */
	async forBill(
		input: {
			name: string;
			categoryKey: string;
			locationId: string;
			costINR: number;
			putToUseOn: string;
			inputGst: 'claimed' | 'blocked';
		},
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<NewAsset> {
		// The presets in force on the day it was put to use (dated rule data).
		const rules = assetRulesOn(input.putToUseOn);
		const preset = rules.categories.find((c) => c.key === input.categoryKey);
		if (!preset) throw refuse('asset_category_unknown');
		const booksStartOn = await this.booksStart();
		const older = booksStartOn !== null && input.putToUseOn < booksStartOn;
		return this.checked(
			FixedAssetWrite.parse({
				...input,
				method: 'slm',
				lifeMonths: preset.lifeYears * 12,
				residualINR: Math.round(input.costINR * rules.residualPercent) / 100,
				run: 'monthly',
				taxRatePct: preset.taxRatePct,
				...(older ? { depreciationBeforeBooksINR: 0 } : {}),
				acquisition: {
					kind: 'books',
					...(older
						? { ledgerId: await this.assetLedgerFor(input.categoryKey, principal?.userId ?? null) }
						: {}),
				},
			}),
			principal,
			now,
			`fa_${randomUUID()}`,
		);
	}

	/**
	 * The equipment of a posted bill, saved in the step that posts it: the bill is never in the books without it.
	 * `reference` is the bill's number and supplier, kept as issued on purpose: a posted bill keeps both.
	 */
	async addForBill(
		{ write, ...rest }: NewAsset,
		reference: string,
		now: Date,
		context: TransactionContext,
	): Promise<FixedAsset> {
		try {
			return await this.insertTagged({ ...rest, write: { ...write, reference } }, now, context);
		} catch (error) {
			throw tagTaken(error) ? new ConflictException(accountsRefusal('fixed_asset_changed')) : error;
		}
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
	 * cost of the assets filed in it and still in the books that day (an asset leaves with its disposal's or its
	 * correction's voucher; one marked disposed with no entry stays), so a wrong ledger or an opening import in another
	 * ledger shows as a difference; and the depreciation taken against the accumulated depreciation ledger on the
	 * books' eve (the earlier books' depreciation) or from the last month posted onwards.
	 */
	async ledgerTie(
		on: string | undefined,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AssetLedgerTie> {
		if (on) await this.viewed?.check(on, 'on', now);
		const day = on ?? istDay(now);
		const [chart, assets, booksStartOn] = await Promise.all([
			this.ledger.chart(),
			this.assets.list({ cancelled: true }),
			this.booksStart(),
		]);
		const balances = await this.ledger.balancesAtLocations(day, principal, []);
		const under = underFixedAssets(chart);
		const fixed = chart.ledgers.filter((l) => under(l.groupId));
		// By its role; by its name only in books whose ledger was made before it had one (release step 0088 gives it).
		const accumulated =
			fixed.find((l) => rolesOf(l).includes(ACCUMULATED_DEPRECIATION.role)) ??
			fixed.find((l) => l.name === ACCUMULATED_DEPRECIATION.name) ??
			null;
		const inBooks = (a: FixedAsset) => (goneOn(a) ?? '9999-12-31') > day;
		const standing = assets.filter((a) => a.putToUseOn <= day && inBooks(a));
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
		// The last month posted: a disposal charges its own asset up to its day only, so it names none.
		const through = assets.reduce<string | null>(
			(last, a) =>
				a.depreciatedThrough && !a.disposal && (!last || a.depreciatedThrough > last)
					? a.depreciatedThrough
					: last,
			null,
		);
		const knownFrom = through ? monthEnd(through) : eve;
		let registerPaise: number | null = null;
		if (eve !== null && day === eve)
			registerPaise = standing.reduce((sum, a) => sum + paise(a.depreciationBeforeBooksINR ?? 0), 0);
		else if (knownFrom === null || day >= knownFrom)
			// An asset disposed of after the day still carried what it had taken before its disposal.
			registerPaise = standing.reduce(
				(sum, a) => sum + (a.disposal?.before.accumulatedPaise ?? a.accumulatedPaise),
				0,
			);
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
	 * V-14 (CA round 4 K1.1 a): an asset used before the books start keeps its original cost and date, with what the
	 * earlier books charged up to their eve; that much is taken, and these books go on from their first month. Only such
	 * an asset carries earlier depreciation, never more than its cost less its residual value.
	 */
	private earlier(
		asset: Pick<FixedAssetWrite, 'putToUseOn' | 'costINR' | 'residualINR'>,
		amountINR: number,
		booksStartOn: string | null,
	): { accumulatedPaise: number; depreciatedThrough: string | null } {
		// DT-03: the earlier books end on the books' eve, so without a books start there is no "earlier".
		if (amountINR && booksStartOn === null) throw refuse('books_start_not_set');
		const before = booksStartOn !== null && asset.putToUseOn < booksStartOn;
		if (amountINR && !before) throw refuse('asset_earlier_depreciation_after_books');
		if (paise(amountINR) > paise(asset.costINR) - paise(asset.residualINR))
			throw refuse('asset_earlier_depreciation_above_cost');
		return {
			accumulatedPaise: paise(amountINR),
			depreciatedThrough: before ? previousMonth((booksStartOn as string).slice(0, 7)) : null,
		};
	}

	/**
	 * NA-04: a ledger under Fixed assets by the role it plays, so a renamed one is still the same ledger; made, with its
	 * role, the first time it is needed (one id per role: two first uses at once make one). Books whose ledger was made
	 * by its name before it had a role are read by that name until release step 0088 gives it the role.
	 */
	private async ledgerUnderFixedAssets(wanted: { role: string; name: string }, by: string | null): Promise<string> {
		const chart = await this.ledger.chart();
		const group = chart.groups.find((g) => g.systemKey === FIXED_ASSETS_GROUP);
		if (!group) throw refuse('books_not_set_up');
		const active = chart.ledgers.filter((l) => l.active !== false);
		const found =
			active.find((l) => rolesOf(l).includes(wanted.role)) ??
			active.find((l) => l.groupId === group.id && l.name === wanted.name);
		return found?.id ?? this.ledger.ensureRoleLedger(wanted.role, wanted.name, FIXED_ASSETS_GROUP, by);
	}

	private check(
		write: Pick<FixedAssetWrite, 'categoryKey' | 'residualINR' | 'method'>,
		costINR: number,
		putToUseOn: string,
	) {
		if (!assetRulesOn(putToUseOn).categories.some((c) => c.key === write.categoryKey))
			throw refuse('asset_category_unknown');
		if (write.residualINR > costINR) throw refuse('asset_residual_above_cost');
		// NB-10: written-down value has no rate for an asset with no residual value.
		if (lacksResidual(write)) throw refuse('asset_wdv_needs_residual');
	}

	/**
	 * R2 Save asset, once for one opening of the form (R5-15): the asset's id is `fa_<form key>`, so sent again after an
	 * answer that never came, or twice at the same moment, it is one asset and one purchase entry. Sent again with other
	 * details it is refused by the tag the first one has.
	 */
	async add(
		write: FixedAssetCreate,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const { requestKey, ...asset } = write;
		const id = `fa_${requestKey}`;
		const earlier = await this.assets.get(id);
		return earlier ? this.sameAsset(earlier, asset) : this.create(asset, principal, now, id);
	}

	/** The asset an earlier press of the same form added; refused by its tag when this press says something else. */
	private sameAsset(earlier: FixedAsset, write: FixedAssetWrite): FixedAsset {
		const same =
			earlier.status === 'active' &&
			earlier.name === write.name &&
			earlier.categoryKey === write.categoryKey &&
			earlier.locationId === write.locationId &&
			earlier.costINR === write.costINR &&
			earlier.putToUseOn === write.putToUseOn &&
			(earlier.acquisitionVoucherId !== null) === (write.acquisition.kind === 'post');
		if (!same) throw new ConflictException(accountsRefusal('asset_already_added', { tag: earlier.tag }));
		return earlier;
	}

	/** A new asset judged against the rules and the books before anything of it is saved, with the ledger it sits in. */
	private async checked(
		write: FixedAssetWrite,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
		id: string,
	): Promise<NewAsset> {
		this.check(write, write.costINR, write.putToUseOn);
		await checkDay(this.dates, 'asset.putToUseOn', write.putToUseOn, principal, { now });
		const booksStartOn = await this.booksStart();
		const opening = this.earlier(write, write.depreciationBeforeBooksINR ?? 0, booksStartOn);
		// V-14: an asset used before the books start is in their opening balances; its purchase is never posted again.
		if (write.acquisition.kind === 'post' && opening.depreciatedThrough) throw refuse('asset_post_before_books');
		// Silence is not nil: what the earlier books charged, and the ledger the opening balances hold its cost in.
		if (opening.depreciatedThrough && write.depreciationBeforeBooksINR === undefined)
			throw refuse('asset_earlier_depreciation_needed', { tag: write.name });
		if (opening.depreciatedThrough && !write.acquisition.ledgerId) throw refuse('asset_cost_ledger_needed');
		const by = principal?.userId ?? null;
		if (write.acquisition.kind === 'post')
			await refuseOthersCashBox(this.cash, await this.ledger.chart(), write.acquisition.ledgerId, by, principal);
		const assetLedgerId =
			write.acquisition.kind === 'books' && write.acquisition.ledgerId
				? await this.fixedAssetLedger(write.acquisition.ledgerId)
				: await this.ledgerUnderFixedAssets(
						// check() let only a known category through, and every category has its ledger.
						FIXED_ASSET_LEDGERS[write.categoryKey] as { role: string; name: string },
						by,
					);
		return { id, write, opening, assetLedgerId, by, mayPost: mayPostWhenClosed(principal) };
	}

	/** An asset's tag, its ledger, and its purchase posted when it isn't in the books yet. */
	async create(
		write: FixedAssetWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		id = `fa_${randomUUID()}`,
	): Promise<FixedAsset> {
		const asset = await this.checked(write, principal, now, id);
		// The tag is the count of assets plus one, and one asset per tag is a unique key (`once-per.ts`). Two assets saved
		// at the same moment read the same count: the second's whole save is undone by the key and tried again with the
		// next tag, so neither is refused and no tag is given twice. A tag is not a GST number, so it may skip one.
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.transactions.withTransaction((context) => this.insertTagged(asset, now, context));
			} catch (error) {
				if (!tagTaken(error)) throw error;
				// The key that was taken may be this asset's own id: the same form, sent twice at the same moment.
				const earlier = await this.assets.get(id);
				if (earlier) return this.sameAsset(earlier, write);
				if (attempt === TAG_ATTEMPTS) throw new ConflictException(accountsRefusal('fixed_asset_changed'));
			}
		}
	}

	/**
	 * One try at saving a new asset under the next tag: its purchase posted and the asset written, in the running step.
	 * The assets are counted in that step too, so each of two on one bill gets a tag of its own.
	 */
	private async insertTagged(
		{ id, write, opening, assetLedgerId, by, mayPost }: NewAsset,
		now: Date,
		context: TransactionContext,
	): Promise<FixedAsset> {
		const { acquisition, ...fields } = write;
		const tag = `FA-${String((await this.assets.count(context)) + 1).padStart(4, '0')}`;
		const voucher =
			acquisition.kind === 'post'
				? await this.ledger.post(
						{
							kind: 'journal',
							date: write.putToUseOn,
							narration: `Fixed asset ${tag} · ${write.name}`,
							source: { type: 'fixedAsset', id, number: tag },
							idempotencyKey: `fixedAsset:${id}`,
							mayPostWhenClosed: mayPost,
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
			charges: [],
			disposal: null,
			disposalRuns: 0,
			salesTakenBack: [],
			cancellation: null,
			...opening,
			assetLedgerId,
			acquisitionVoucherId: voucher?.id ?? null,
			createdBy: by,
			createdAt: now.toISOString(),
			updatedAt: now.toISOString(),
			version: 0,
		};
		// Refused with `fixed_asset_tag_taken` when another asset took the tag meanwhile: `create` tries the next.
		await this.assets.insert(asset, context);
		return asset;
	}

	private async save(asset: FixedAsset, version: number, context?: TransactionContext) {
		try {
			return await this.assets.save(asset, version, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'fixed_asset_changed')
				throw new ConflictException(accountsRefusal('fixed_asset_changed'));
			throw error;
		}
	}

	/**
	 * R4 Edit: the asset's details and its depreciation settings for the months still to come; V-14 its earlier books'
	 * depreciation while these books have charged it nothing from the day they start (asked for before anything else is
	 * saved, when nothing was said of it); F-06 the ledger that holds an asset already in the books.
	 */
	async update(id: string, edit: FixedAssetEdit, now = new Date()): Promise<FixedAsset> {
		const current = await this.get(id);
		if (current.status === 'disposed') throw refuse('fixed_asset_disposed');
		if (current.status === 'cancelled') throw refuse('fixed_asset_cancelled');
		const { version, depreciationBeforeBooksINR, assetLedgerId, ...fields } = edit;
		this.check(fields, current.costINR, current.putToUseOn);
		const next: FixedAsset = { ...current, ...fields, updatedAt: now.toISOString() };
		const booksStartOn = await this.booksStart();
		const older = booksStartOn !== null && current.putToUseOn < booksStartOn;
		if (
			depreciationBeforeBooksINR !== undefined &&
			depreciationBeforeBooksINR !== current.depreciationBeforeBooksINR &&
			(older || depreciationBeforeBooksINR > 0)
		) {
			const opening = this.earlier(next, depreciationBeforeBooksINR, booksStartOn);
			if (chargedInBooks(current, booksStartOn)) throw refuse('asset_depreciation_posted');
			// The figure is all the asset took before these books, so any month charged here before they start is in it.
			Object.assign(next, opening, { depreciationBeforeBooksINR, charges: [], yearOpening: null });
		}
		if (lacksEarlier(next, booksStartOn)) throw refuse('asset_earlier_depreciation_needed', { tag: current.tag });
		if (assetLedgerId !== undefined && assetLedgerId !== current.assetLedgerId) {
			// A purchase posted from the register sits in the ledger it was posted to.
			if (current.acquisitionVoucherId) throw refuse('asset_ledger_posted');
			next.assetLedgerId = await this.fixedAssetLedger(assetLedgerId);
		}
		return this.save(next, version);
	}

	/** The first of these months whose depreciation run is not posted; null when every one is. */
	private async unposted(months: readonly string[]): Promise<string | null> {
		for (const month of months) if (!(await monthRun(this.books, month)).standing) return month;
		return null;
	}

	/**
	 * The GST side of a sale: money goes with a price and into a bank or a cash box, a box only of a location the person
	 * works at (R4-18); GST (and any more payable on the sale) needs a registration the asset's location falls under, not on composition that day, and a rate in force
	 * that day. Another State than the registration's means IGST.
	 */
	private async saleOf(
		asset: FixedAsset,
		write: AssetDisposal,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ sale: { gstRatePct: number; interState: boolean } | null; gstRegistrationId: string | null }> {
		const priced = write.proceedsINR > 0;
		if (priced && !write.receivedInLedgerId) throw refuse('asset_sale_ledger_needed');
		if (!priced && (write.sale || write.receivedInLedgerId)) throw refuse('asset_sale_without_price');
		if (write.receivedInLedgerId) {
			const chart = await this.ledger.chart();
			if (!payingChart(chart).ledgers.some((l) => l.id === write.receivedInLedgerId))
				throw refuse('asset_sale_ledger_not_money');
			const by = principal?.userId ?? null;
			await refuseOthersCashBox(this.cash, chart, write.receivedInLedgerId, by, principal);
		}
		if (!write.sale && !write.extraGst) return { sale: null, gstRegistrationId: null };
		const registrationId = (await this.gstPlaces?.registrationOf(asset.locationId)) ?? null;
		const registration = registrationId ? await this.company?.getRegistration(registrationId) : null;
		if (!registration || !this.templates) throw refuse('asset_sale_no_gstin');
		const terms = termsOn(registration, write.on);
		if (terms?.kind === 'composition') throw refuse('asset_sale_composition');
		if (!write.sale) return { sale: null, gstRegistrationId: registration.id };
		const offRate = rateNotInForce(write.sale.gstRatePct, write.on, await gstLaw(this.templates));
		if (offRate) throw new BadRequestException(codedRefusal('gst_rate_not_in_force', rateNotInForceWords(offRate)));
		// GSTR-1 can't be approved with fewer HSN digits than the registration shows.
		if (terms && write.sale.hsn.length < terms.hsnDigits)
			throw refuse('asset_sale_hsn_digits', { digits: String(terms.hsnDigits) });
		// GSTR-1 has no line for IGST on a sale inside the State; where it is reported waits for the CA.
		if (write.extraGst?.igstINR && write.sale.stateCode === registration.stateCode)
			throw refuse('asset_extra_tax_head');
		await this.numberStands(registration.id, 'taxInvoice', write.sale.invoiceNumber, write.on);
		return {
			sale: {
				gstRatePct: write.sale.gstRatePct,
				interState: write.sale.stateCode !== registration.stateCode,
			},
			gstRegistrationId: registration.id,
		};
	}

	/** Refuses a typed number the GST return could not take: too late to change once its day is closed or filed. */
	private async numberStands(
		gstRegistrationId: string,
		series: 'taxInvoice' | 'creditNote',
		number: string,
		day: string,
	): Promise<void> {
		const problem = await this.numbers?.numberProblem(gstRegistrationId, { series, number, day });
		if (problem) throw refuse(problem, { number });
	}

	/** Everything a disposal will post, or why it can't: nothing is written here. */
	private async disposalPlan(
		current: FixedAsset,
		write: AssetDisposal,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<DisposalPlan> {
		if (current.status === 'cancelled') throw refuse('fixed_asset_cancelled');
		// An asset marked disposed while a disposal posted nothing has no entry yet; it is posted now.
		if (current.disposal) throw refuse('fixed_asset_disposed');
		const stamp = await checkDay(this.dates, 'assetDisposal.on', write.on, principal, {
			now,
			record: inUseFacts(current),
			path: 'on',
		});
		if (lacksResidual(current)) throw refuse('asset_wdv_needs_residual', { tag: current.tag });
		const booksStartOn = await this.booksStart();
		if (lacksEarlier(current, booksStartOn))
			throw refuse('asset_earlier_depreciation_needed', { tag: current.tag });
		const { yearStart, firstMonth } = await this.terms();
		const asset: AssetToDispose = {
			...stateOf(current, firstMonth),
			depreciatedThrough: current.depreciatedThrough,
			charges: current.charges,
			earlierPaise: paise(current.depreciationBeforeBooksINR ?? 0),
			firstMonth: firstMonthInBooks(current.putToUseOn, booksStartOn),
		};
		// One depreciated once a year waits only for its year's run; its other months are charged with the disposal.
		const first = await this.unposted(
			monthsBehind(asset, write.on).filter((month) => chargedByRun(current.run, month, yearStart)),
		);
		if (first) throw refuse('asset_disposal_month_first', { month: first });
		const { sale, gstRegistrationId } = await this.saleOf(current, write, principal);
		const depreciation = depreciationToDay(asset, write.on, yearStart);
		const figures = disposalFigures({
			costPaise: asset.costPaise,
			depreciation,
			proceedsINR: write.proceedsINR,
			sale,
			extraGst: write.extraGst,
		});
		return {
			stamp,
			depreciation,
			figures,
			gstRegistrationId,
			lines: (accumulatedLedgerId) =>
				disposalLines(asset.costPaise, figures, write.extraGst, {
					assetLedgerId: current.assetLedgerId,
					accumulatedLedgerId,
					receivedInLedgerId: write.receivedInLedgerId,
				}),
		};
	}

	/** What a disposal comes to before it is posted: depreciation to the day, book value, GST, profit or loss. */
	async disposalPreview(
		id: string,
		write: AssetDisposal,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<AssetDisposalFigures> {
		return (await this.disposalPlan(await this.get(id), write, principal, now)).figures;
	}

	/** A write two people sent at once: the voucher's key or the asset's version lets one through. */
	private async once<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		try {
			return await this.transactions.withTransaction(work);
		} catch (error) {
			if (error instanceof Error && error.message === 'duplicate_voucher_key')
				throw new ConflictException(accountsRefusal('fixed_asset_changed'));
			throw error;
		}
	}

	/**
	 * R4 Dispose (sold, scrapped or given away): one journal dated the day it goes, in the transaction that marks the
	 * asset. It charges depreciation up to that day, takes the asset's cost and its depreciation out of the books,
	 * brings the money in with the GST on the sale, and takes the difference to Profit or loss on sale of assets. Its
	 * key is the asset and the disposal's count, so a second press or a second API copy posts nothing. An asset marked
	 * disposed with no entry in the books is posted the same way.
	 */
	async dispose(
		id: string,
		write: AssetDisposal,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.get(id);
		const plan = await this.disposalPlan(current, write, principal, now);
		const by = principal?.userId ?? null;
		const run = current.disposalRuns + 1;
		const accumulatedLedgerId = await this.ledgerUnderFixedAssets(ACCUMULATED_DEPRECIATION, by);
		if (plan.figures.resultPaise)
			await this.ledger.ensureRoleLedger(
				ASSET_SALE_RESULT.role,
				ASSET_SALE_RESULT.name,
				ASSET_SALE_RESULT.groupKey,
				by,
			);
		const at = now.toISOString();
		return this.once(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'journal',
					date: write.on,
					narration: write.proceedsINR
						? `Fixed asset ${current.tag} sold · ${current.name}`
						: `Fixed asset ${current.tag} scrapped · ${current.name}`,
					source: { type: 'fixedAsset', id, number: current.tag },
					idempotencyKey: disposalKey(id, run),
					stamp: plan.stamp,
					about: { party: write.sale?.buyerName },
					mayPostWhenClosed: mayPostWhenClosed(principal),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					lines: plan.lines(accumulatedLedgerId).map((line) => ({ ...line, locationId: current.locationId })),
				},
				context,
				by,
			);
			return this.save(
				{
					...current,
					status: 'disposed',
					disposedOn: write.on,
					disposalINR: write.proceedsINR,
					accumulatedPaise: plan.depreciation.accumulatedPaise,
					depreciatedThrough: write.on.slice(0, 7),
					charges: plan.depreciation.charges,
					disposalRuns: run,
					disposal: {
						voucherId: voucher.id,
						journalNumber: null,
						bookedOn: voucher.date,
						figures: plan.figures,
						receivedInLedgerId: write.receivedInLedgerId,
						sale: write.sale,
						extraGst: write.extraGst,
						gstRegistrationId: plan.gstRegistrationId,
						before: {
							accumulatedPaise: current.accumulatedPaise,
							depreciatedThrough: current.depreciatedThrough,
							charges: current.charges,
						},
						by,
						at,
					},
					updatedAt: at,
				},
				write.version,
				context,
			);
		});
	}

	/**
	 * An asset marked disposed while a disposal posted nothing, whose entry the accountant made by hand: the voucher is
	 * named, so the disposal is never posted a second time. It must be a standing voucher that takes cost out of the
	 * asset's own ledger.
	 */
	async disposalJournalled(
		id: string,
		write: AssetDisposalJournalled,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.get(id);
		if (current.status !== 'disposed' || current.disposal) throw refuse('asset_disposal_has_entry');
		const { items } = await this.books.listVouchers({
			from: current.putToUseOn,
			to: istDay(now),
			kinds: [],
			search: write.voucherNumber,
			page: 1,
			pageSize: 100,
		});
		const journal = items.find(
			(voucher) =>
				voucher.number.toUpperCase() === write.voucherNumber.toUpperCase() &&
				!voucher.reversedById &&
				!voucher.reversalOfId &&
				voucher.lines.some((line) => line.ledgerId === current.assetLedgerId && line.creditPaise > 0),
		);
		if (!journal) throw refuse('asset_disposal_journal_unknown');
		const at = now.toISOString();
		return this.save(
			{
				...current,
				disposal: {
					voucherId: null,
					journalNumber: journal.number,
					bookedOn: journal.date,
					figures: null,
					receivedInLedgerId: null,
					sale: null,
					extraGst: null,
					gstRegistrationId: null,
					before: {
						accumulatedPaise: current.accumulatedPaise,
						depreciatedThrough: current.depreciatedThrough,
						charges: current.charges,
					},
					by: principal?.userId ?? null,
					at,
				},
				updatedAt: at,
			},
			write.version,
		);
	}

	/** The sale of a disposal as the GST returns go on reading it once the asset is back; none without GST. */
	private takenBack(
		current: FixedAsset,
		entry: AssetDisposalEntry,
		how: Pick<AssetSaleTakenBack, 'note' | 'takenBackOn' | 'voucherId' | 'reason' | 'by' | 'at'>,
	): AssetSaleTakenBack[] {
		if (!entry.figures || !current.disposedOn || !(entry.sale || entry.extraGst)) return [];
		return [
			{
				run: current.disposalRuns,
				soldOn: current.disposedOn,
				bookedOn: entry.bookedOn,
				figures: entry.figures,
				sale: entry.sale,
				extraGst: entry.extraGst,
				gstRegistrationId: entry.gstRegistrationId,
				soldAt: entry.at,
				...how,
			},
		];
	}

	/** The asset in use again, with its depreciation as it stood before the disposal. */
	private inUseAgain(
		current: FixedAsset,
		entry: AssetDisposalEntry,
		back: AssetSaleTakenBack[],
		at: string,
	): FixedAsset {
		return {
			...current,
			...entry.before,
			status: 'active',
			disposedOn: null,
			disposalINR: null,
			disposal: null,
			salesTakenBack: [...current.salesTakenBack, ...back],
			updatedAt: at,
		};
	}

	/**
	 * The day an undo is booked. Without GST: today. A sale with GST undone in a later month is turned round on the
	 * sale's own day in the books, so that month's books and its return both lose it; once that month takes no posting,
	 * the sale stands in it and is taken back by a credit note instead (`creditNote`).
	 */
	private async undoDay(
		entry: AssetDisposalEntry,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<string> {
		const today = istDay(now);
		if (!(entry.sale || entry.extraGst) || entry.bookedOn.slice(0, 7) === today.slice(0, 7)) return today;
		const open = await this.ledger.dayOpenFor(
			entry.bookedOn,
			'fixedAsset',
			entry.gstRegistrationId,
			mayPostWhenClosed(principal),
		);
		if (!open) throw refuse(entry.sale ? 'asset_sale_needs_note' : 'undo_gst_filed');
		return entry.bookedOn;
	}

	/**
	 * Undo a disposal: its voucher is turned round (the ledger's linked reversal, on the day `undoDay` gives) and the
	 * asset is in use again with its depreciation as it stood before, in one transaction. Held by what holds any
	 * document's undo: a matched bank line, a closed cash sheet, a filed GST return (a sale is then taken back by a
	 * credit note). A disposal that names a hand journal lets go of that name only; the journal itself is reversed on
	 * its own page.
	 */
	async undoDisposal(
		id: string,
		write: AssetDisposalUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.get(id);
		const entry = current.disposal;
		if (current.status !== 'disposed' || !entry) throw refuse('asset_disposal_no_entry');
		const at = now.toISOString();
		if (!entry.voucherId) return this.save({ ...current, disposal: null, updatedAt: at }, write.version);
		const keys = [disposalKey(id, current.disposalRuns)];
		const hold = await this.ledger.undoHold(keys, istDay(now));
		if (hold) throw refuse(hold === 'undo_gst_filed' && entry.sale ? 'asset_sale_needs_note' : hold);
		const on = await this.undoDay(entry, principal, now);
		const by = principal?.userId ?? null;
		return this.once(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				keys,
				{ on, reason: `Disposal of ${current.tag} undone: ${write.reason}` },
				context,
				by,
				mayPostWhenClosed(principal),
			);
			const back = this.takenBack(current, entry, {
				note: null,
				takenBackOn: reversal?.date ?? on,
				voucherId: reversal?.id ?? null,
				reason: write.reason,
				by,
				at,
			});
			return this.save(this.inUseAgain(current, entry, back, at), write.version, context);
		});
	}

	/**
	 * A sold asset taken back with a credit note: the buyer sent it back, or the return of the sale's month is filed. The
	 * sale stays in the books and the return of its month; one voucher, dated the note's day, turns it round there, pays
	 * the money back from the ledger it came into, and lowers that month's return by the tax the invoice charged. Once
	 * per disposal, by the voucher's key. Refused after the last day a note on that invoice can lower tax (s.34(2)).
	 */
	async creditNote(
		id: string,
		write: AssetSaleNoteWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.get(id);
		const entry = current.disposal;
		if (
			current.status !== 'disposed' ||
			!entry?.sale ||
			!entry.figures ||
			!entry.gstRegistrationId ||
			!current.disposedOn
		)
			throw refuse('asset_note_no_sale');
		const stamp = await checkDay(this.dates, 'assetSaleNote.on', write.on, principal, {
			now,
			record: soldFacts(current.disposedOn),
			path: 'on',
		});
		const lastDay = await this.noteDeadline(current.disposedOn, entry.gstRegistrationId);
		if (lastDay && (write.bookOn ?? write.on) > lastDay) throw refuse('asset_note_too_late', { date: lastDay });
		await this.numberStands(entry.gstRegistrationId, 'creditNote', write.number, write.on);
		const by = principal?.userId ?? null;
		const run = current.disposalRuns;
		const lines = saleNoteLines(paise(current.costINR), entry.figures, {
			assetLedgerId: current.assetLedgerId,
			accumulatedLedgerId: await this.ledgerUnderFixedAssets(ACCUMULATED_DEPRECIATION, by),
			receivedInLedgerId: entry.receivedInLedgerId,
		});
		await this.ledger.ensureRoleLedger(
			ASSET_SALE_RESULT.role,
			ASSET_SALE_RESULT.name,
			ASSET_SALE_RESULT.groupKey,
			by,
		);
		const at = now.toISOString();
		return this.once(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'journal',
					date: write.on,
					narration:
						`Credit note ${write.number}: fixed asset ${current.tag} taken back · ${write.reason}`.slice(
							0,
							500,
						),
					source: { type: 'fixedAsset', id, number: current.tag },
					idempotencyKey: saleNoteKey(id, run),
					stamp,
					about: { party: entry.sale?.buyerName, reason: write.reason },
					mayPostWhenClosed: mayPostWhenClosed(principal),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					lines: lines.map((line) => ({ ...line, locationId: current.locationId })),
				},
				context,
				by,
			);
			const back = this.takenBack(current, entry, {
				note: { number: write.number, date: write.on },
				takenBackOn: voucher.date,
				voucherId: voucher.id,
				reason: write.reason,
				by,
				at,
			});
			return this.save(this.inUseAgain(current, entry, back, at), write.version, context);
		});
	}

	/** s.34(2): the last day a credit note on a sale of that day can lower tax, by RS-GST; null with no rule in force. */
	private async noteDeadline(soldOn: string, gstRegistrationId: string): Promise<string | null> {
		const law = this.templates ? await gstLaw(this.templates) : [];
		const year = financialYear(soldOn.slice(0, 7), law);
		const annual = annualFiledOn((await this.filings?.list()) ?? [], gstRegistrationId, law);
		return creditNoteDeadline(soldOn, law, (year && annual.get(year.label)) ?? null);
	}

	/**
	 * A-19, an asset entered by mistake (an annual contract billed as equipment): its cost moves from the asset's ledger
	 * to the one it belonged to, the depreciation these books charged on it is taken back, and the asset leaves the
	 * register, kept for its history. The voucher is dated the day of the correction, so the supplier's bill, its GST
	 * and the months already filed or locked stay as they are. Once per asset, by the voucher's key.
	 */
	async correct(
		id: string,
		write: AssetCorrection,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FixedAsset> {
		const current = await this.get(id);
		if (current.status === 'cancelled') throw refuse('fixed_asset_cancelled');
		if (current.status === 'disposed') throw refuse('fixed_asset_disposed');
		const stamp = await checkDay(this.dates, 'assetCorrection.on', write.on, principal, {
			now,
			record: inUseFacts(current),
			path: 'on',
		});
		// Depreciation of the earlier books is part of their closed years: nothing here can take it back.
		if (current.depreciationBeforeBooksINR) throw refuse('asset_correction_before_books');
		if (lacksEarlier(current, await this.booksStart()))
			throw refuse('asset_earlier_depreciation_needed', { tag: current.tag });
		if (!mistakenAssetLedgers(await this.ledger.chart()).some((l) => l.id === write.ledgerId))
			throw refuse('asset_correction_ledger');
		const by = principal?.userId ?? null;
		const accumulatedLedgerId = await this.ledgerUnderFixedAssets(ACCUMULATED_DEPRECIATION, by);
		const at = now.toISOString();
		return this.once(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'journal',
					date: write.on,
					narration: `Fixed asset ${current.tag} entered by mistake · ${current.name}: ${write.reason}`.slice(
						0,
						500,
					),
					source: { type: 'fixedAsset', id, number: current.tag },
					idempotencyKey: correctionKey(id),
					stamp,
					about: { reason: write.reason },
					mayPostWhenClosed: mayPostWhenClosed(principal),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					lines: correctionLines({
						costPaise: paise(current.costINR),
						chargedPaise: current.accumulatedPaise,
						assetLedgerId: current.assetLedgerId,
						accumulatedLedgerId,
						toLedgerId: write.ledgerId,
					}).map((line) => ({ ...line, locationId: current.locationId })),
				},
				context,
				by,
			);
			return this.save(
				{
					...current,
					status: 'cancelled',
					cancellation: {
						kind: 'not_an_asset',
						on: voucher.date,
						reason: write.reason,
						voucherId: voucher.id,
						ledgerId: write.ledgerId,
						by,
						at,
					},
					updatedAt: at,
				},
				write.version,
				context,
			);
		});
	}

	/**
	 * A-19: the assets an expense bill made leave the register with it, in the cancel's own transaction, while nothing
	 * stands on them. One with depreciation charged, sold, or already corrected holds the bill, with its tag: its own
	 * page puts it right. Each is read and saved by its version in that transaction, so a depreciation run or a sale at
	 * the same moment lets only one of the two through.
	 */
	async cancelWithBill(
		ids: readonly string[],
		reason: string,
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		for (const id of ids) {
			const asset = await this.assets.get(id, context);
			if (!asset) throw new NotFoundException(accountsRefusal('fixed_asset_not_found'));
			const charged = asset.charges.length > 0 || asset.accumulatedPaise > 0;
			const hold =
				asset.status === 'cancelled'
					? 'expense_bill_asset_corrected'
					: asset.status === 'disposed'
						? 'expense_bill_asset_disposed'
						: charged
							? 'expense_bill_asset_depreciated'
							: null;
			if (hold) throw refuse(hold, { tag: asset.tag });
			await this.save(
				{
					...asset,
					status: 'cancelled',
					cancellation: {
						kind: 'bill_cancelled',
						on: istDay(now),
						reason,
						voucherId: null,
						ledgerId: null,
						by,
						at: now.toISOString(),
					},
					updatedAt: now.toISOString(),
				},
				asset.version,
				context,
			);
		}
	}

	/**
	 * A-23: written-down-value assets whose months charged before the register kept each month's figure (by a twelfth of
	 * the yearly rate on each month's own book value) differ from the yearly rate on the year's opening value. Read
	 * only: posted months stay as posted, and the life's last month takes whatever is left above residual.
	 */
	async methodCheck(): Promise<AssetMethodCheck> {
		const booksStartOn = await this.booksStart();
		const { yearStart, firstMonth } = await this.terms();
		const rows: AssetMethodCheck['rows'] = [];
		for (const asset of await this.assets.list()) {
			if (asset.status !== 'active' || asset.method !== 'wdv' || lacksResidual(asset)) continue;
			const fromMonth = firstMonthInBooks(asset.putToUseOn, booksStartOn);
			const kept = asset.charges[0]?.month;
			const throughMonth = kept ? previousMonth(kept) : asset.depreciatedThrough;
			if (!throughMonth || throughMonth < fromMonth) continue;
			const earlier = paise(asset.depreciationBeforeBooksINR ?? 0);
			const takenPaise =
				asset.accumulatedPaise - earlier - asset.charges.reduce((sum, charge) => sum + charge.paise, 0);
			const byMethodPaise =
				chargeMonths(
					{ ...stateOf(asset, firstMonth), accumulatedPaise: earlier, yearOpening: null },
					fromMonth,
					throughMonth,
					yearStart,
				).accumulatedPaise - earlier;
			if (byMethodPaise === takenPaise) continue;
			rows.push({
				assetId: asset.id,
				tag: asset.tag,
				name: asset.name,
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
	 * Each asset's depreciation for the month, skipping ones already depreciated for it. An asset that joined the
	 * register after earlier months were posted is charged for those months too, in this one (`fromMonth` on its row),
	 * and so is one depreciated once a year, in the last month of the books' year. `behind` is the first earlier month
	 * still to be posted, which goes before this one.
	 */
	private async rows(
		month: string,
		booksStartOn: string | null,
	): Promise<{ rows: DueRow[]; behind: string | null; needResidual: string[]; needEarlier: string[] }> {
		const rows: DueRow[] = [];
		const needResidual: string[] = [];
		const needEarlier: string[] = [];
		let behind: string | null = null;
		const { yearStart, firstMonth } = await this.terms();
		// Read once per month however many assets missed it.
		const postedIn = new Map<string, boolean>();
		for (const asset of await this.assets.list()) {
			// A disposal charges its asset up to its own day.
			if (asset.disposal || (asset.depreciatedThrough && asset.depreciatedThrough >= month)) continue;
			if (asset.disposedOn && asset.disposedOn.slice(0, 7) < month) continue;
			if (!chargedByRun(asset.run, month, yearStart)) continue;
			const next = nextMonth(asset, booksStartOn);
			if (next > month) continue;
			const state = stateOf(asset, firstMonth);
			if (state.costPaise - state.residualPaise - state.accumulatedPaise <= 0) continue;
			if (lacksEarlier(asset, booksStartOn)) {
				needEarlier.push(asset.tag);
				continue;
			}
			if (lacksResidual(asset)) {
				needResidual.push(asset.tag);
				continue;
			}
			let from = next;
			for (const missed of monthsFrom(next, previousMonth(month))) {
				if (!chargedByRun(asset.run, missed, yearStart)) continue;
				if (!postedIn.has(missed)) postedIn.set(missed, (await this.unposted([missed])) === null);
				if (postedIn.get(missed)) continue;
				if (!behind || missed < behind) behind = missed;
				// Shown for the month alone until the earlier one is posted.
				from = month;
				break;
			}
			const due = chargeMonths(state, from, month, yearStart);
			const amount = due.accumulatedPaise - asset.accumulatedPaise;
			if (!amount) continue;
			rows.push({
				asset,
				charges: due.charges.map((charge) =>
					charge.month === month ? charge : { ...charge, chargedIn: month },
				),
				yearOpening: asset.method === 'wdv' ? due.yearOpening : null,
				row: {
					assetId: asset.id,
					tag: asset.tag,
					name: asset.name,
					method: asset.method,
					lifeMonths: asset.lifeMonths,
					costPaise: state.costPaise,
					thisMonthPaise: amount,
					bookValueAfterPaise: state.costPaise - due.accumulatedPaise,
					fromMonth: from,
				},
			});
		}
		return { rows, behind, needResidual, needEarlier };
	}

	/** V-14: whether a month lies before the books start, where nothing is depreciated. */
	private beforeBooks(month: string, booksStartOn: string | null): boolean {
		return booksStartOn !== null && month < booksStartOn.slice(0, 7);
	}

	/**
	 * A month's run as it stands: its journal, also one reversed on its own page while the register still counts the
	 * month (Undo this month puts the register right), and the key its next posting takes.
	 */
	private async runOf(month: string): Promise<{ posted: { id: string } | null; nextKey: string }> {
		const { standing, last, nextKey } = await monthRun(this.books, month);
		const counted =
			!standing && last ? (await this.assets.list()).some((asset) => carriesRun(asset, month)) : false;
		return { posted: standing ?? (counted && last ? last.voucher : null), nextKey };
	}

	/** R3 Preview: the month's depreciation, or the journal it was posted in; nothing before the books start. */
	async preview(month: string): Promise<DepreciationRun> {
		const { posted } = await this.runOf(month);
		const booksStartOn = await this.booksStart();
		const due = posted || this.beforeBooks(month, booksStartOn) ? null : await this.rows(month, booksStartOn);
		const rows = due?.rows.map((r) => r.row) ?? [];
		return {
			month,
			rows,
			totalPaise: rows.reduce((sum, r) => sum + r.thisMonthPaise, 0),
			voucherId: posted?.id ?? null,
			needResidual: due?.needResidual ?? [],
			needEarlier: due?.needEarlier ?? [],
		};
	}

	/**
	 * R3 Post: once per month, months in order from the first month each asset is in these books (V-14: never a month
	 * before the books start); each asset keeps what it has taken, month by month. A month undone is posted again under
	 * a key of its own.
	 */
	async post(
		month: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<DepreciationRun> {
		await checkDay(this.dates, 'depreciation.month', month, principal, { now });
		const booksStartOn = await this.booksStart();
		const { posted: already, nextKey } = await this.runOf(month);
		if (already) throw refuse('depreciation_posted');
		const { rows, behind, needResidual, needEarlier } = await this.rows(month, booksStartOn);
		if (needEarlier.length) throw refuse('asset_earlier_depreciation_needed', { tag: needEarlier.join(', ') });
		if (needResidual.length) throw refuse('asset_wdv_needs_residual', { tag: needResidual.join(', ') });
		if (!rows.length) throw refuse('depreciation_nothing');
		if (behind) throw refuse('depreciation_earlier_month_first', { month: behind });
		const chart = await this.ledger.chart();
		let expense: string;
		try {
			expense = resolveRole(chart.ledgers, 'depreciation').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const by = principal?.userId ?? null;
		const accumulated = await this.ledgerUnderFixedAssets(ACCUMULATED_DEPRECIATION, by);
		const byLocation = new Map<string, number>();
		for (const { asset, row } of rows)
			byLocation.set(asset.locationId, (byLocation.get(asset.locationId) ?? 0) + row.thisMonthPaise);
		const voucher = await this.once(async (context) => {
			const posted = await this.ledger.post(
				{
					kind: 'journal',
					date: monthEnd(month),
					narration: `Depreciation for ${month}`,
					source: { type: 'depreciation', id: month, number: null },
					idempotencyKey: nextKey,
					// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
					late: 'automatic',
					mayPostWhenClosed: mayPostWhenClosed(principal),
					lines: [...byLocation.entries()].flatMap(([locationId, amount]) => [
						{ ledger: { id: expense }, locationId, debitPaise: amount },
						{ ledger: { id: accumulated }, locationId, creditPaise: amount },
					]),
				},
				context,
				by,
			);
			for (const { asset, row, charges, yearOpening } of rows)
				await this.save(
					{
						...asset,
						accumulatedPaise: asset.accumulatedPaise + row.thisMonthPaise,
						depreciatedThrough: month,
						charges: [...asset.charges, ...charges],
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
			needResidual: [],
			needEarlier: [],
		};
	}
}
