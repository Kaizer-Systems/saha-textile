import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayBefore } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { LOCATION_KEYS, LocationsGateway, worksAtRows } from '@core/locations/locations.gateway';
import { requestKey, shortDate } from '@core/purchasing/purchasing-format';
import { askAgain, openedByQuery } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import { AssetLeaving } from './asset-leaving';
import { assetProblem } from './asset-problem';

import type { ChartOfAccounts, FixedAsset, PersonChart } from '@saha-textile/contracts';

/** The ledgers in use that sit under the groups of these system keys, however deep. */
function ledgersUnder(chart: ChartOfAccounts, systemKeys: readonly string[]): ChartOfAccounts['ledgers'] {
	const keys = new Set(systemKeys);
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const placed = (groupId: string): boolean => {
		const group = groups.get(groupId);
		if (!group) return false;
		return (
			(group.systemKey !== null && keys.has(group.systemKey)) || (group.parentId ? placed(group.parentId) : false)
		);
	};
	return chart.ledgers.filter((l) => l.active !== false && placed(l.groupId));
}

/**
 * The ledgers an asset can be paid from: cash, bank and suppliers, without the cash boxes of locations the person
 * doesn't work at (R4-18).
 */
export function payingLedgers(chart: PersonChart): { id: string; name: string }[] {
	return ledgersUnder(chart, ['cash_in_hand', 'bank_accounts', 'bank_od', 'sundry_creditors'])
		.filter((l) => !chart.othersCashBoxes?.includes(l.id))
		.map((l) => ({ id: l.id, name: l.name }));
}

/** The ledgers that can hold an asset's cost: under Fixed assets, but not the depreciation taken so far. */
export function assetCostLedgers(chart: ChartOfAccounts): { value: string; label: string }[] {
	return ledgersUnder(chart, ['fixed_assets'])
		.filter((l) => l.systemKey !== 'accumulated_depreciation' && !l.roles.includes('accumulated_depreciation'))
		.map((l) => ({ value: l.id, label: l.name }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/** SLM's monthly amount for the When saved card (paise). */
export function monthlySlm(costINR: number, residualINR: number, lifeMonths: number): number {
	return lifeMonths > 0 ? Math.round(((costINR - residualINR) * 100) / lifeMonths) : 0;
}

/**
 * Add or change a fixed asset (accounts brief R2, R4): the kind sets the presets (Schedule II life, 5% residual, the
 * tax block rate), which can be changed for this asset; a new asset is either already in the books or posted against
 * the ledger it was paid from. One already in the books names the ledger that holds its cost (F-06), and one put to use
 * before the books start says what the earlier books charged (V-14): the server refuses it until both are answered. How
 * it leaves (sold, scrapped, or entered by mistake) is `AssetLeaving`'s.
 */
@Component({
	selector: 'app-asset-form',
	imports: [
		AssetLeaving,
		DateBox,
		NumberDirective,
		PageWrapper,
		ReadFailed,
		RecordMissing,
		Select2,
		Select2OptionDirective,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		RouterLink,
	],
	templateUrl: './asset-form.html',
})
export class AssetFormPage {
	private readonly gateway = inject(AssetsGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly company = inject(CompanyGateway);
	private readonly modals = inject(NgbModal);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	/** Made once for this opening of the form, so an asset sent twice is added once. */
	private readonly key = requestKey('fixed-asset');
	readonly money = rupees;
	readonly monthly = monthlySlm;
	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id'))), { initialValue: null });
	readonly categories = injectQuery(() => ({
		queryKey: ASSET_KEYS.categories,
		queryFn: () => firstValueFrom(this.gateway.categories()),
	}));
	readonly asset = injectQuery(() => ({
		queryKey: ASSET_KEYS.one(this.id() ?? ''),
		queryFn: () => firstValueFrom(this.gateway.one(this.id() as string)),
		enabled: !!this.id(),
		retry: askAgain,
	}));
	readonly opened = openedByQuery(() => !!this.id(), this.asset);
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly paying = computed(() => {
		const chart = this.chart.data();
		return chart ? payingLedgers(chart) : [];
	});
	readonly profile = injectQuery(() => ({
		queryKey: COMPANY_KEYS.profile,
		queryFn: () => firstValueFrom(this.company.profile()),
	}));
	readonly costLedgers = computed(() => {
		const chart = this.chart.data();
		return chart ? assetCostLedgers(chart) : [];
	});

	readonly name = signal('');
	readonly categoryKey = signal('furniture');
	readonly locationId = signal('');
	readonly cost = signal(0);
	readonly putToUseOn = signal('');
	readonly inUseBox = viewChild(DateBox);
	readonly method = signal<'slm' | 'wdv'>('slm');
	readonly lifeMonths = signal(120);
	readonly residual = signal(0);
	readonly run = signal<'monthly' | 'yearly'>('monthly');
	readonly taxRatePct = signal(10);
	readonly inputGst = signal<'claimed' | 'blocked'>('claimed');
	readonly reference = signal('');
	readonly acquisition = signal<'books' | 'post'>('books');
	readonly ledgerId = signal('');
	/** The ledger that holds the cost of an asset already in the books. */
	readonly costLedgerId = signal('');
	/** What the earlier books charged; null while nothing is typed, which is not the same as nothing charged. */
	readonly earlier = signal<number | null>(null);
	/** The day the books start, when the asset was put to use before it. */
	readonly olderThan = computed(() => {
		const start = this.profile.data()?.booksStartOn;
		return start && this.putToUseOn() && this.putToUseOn() < start ? start : null;
	});
	/** The words under the earlier books' depreciation: the day it runs to and the month these books take over. */
	readonly handover = computed(() => {
		const start = this.olderThan();
		return start ? { eve: shortDate(dayBefore(start)), month: start.slice(0, 7) } : null;
	});
	/** The cost ledger is asked for on an asset already in the books; one posted here sits where it was posted. */
	readonly asksCostLedger = computed(() => {
		const a = this.asset.data();
		return this.id() ? !!a && !a.acquisitionVoucherId : this.acquisition() === 'books';
	});
	/** These books have charged it since they start, so the earlier figure stays as it was used. */
	readonly earlierUsed = computed(() => {
		const start = this.olderThan();
		return !!start && (this.asset.data()?.depreciatedThrough ?? '') >= start.slice(0, 7);
	});
	readonly busy = signal(false);
	private loaded = false;

	constructor() {
		effect(() => {
			const a = this.asset.data();
			if (!a || this.loaded) return;
			this.loaded = true;
			this.fill(a);
		});
		effect(() => {
			// An asset is kept at a location the person works at (the list also names the ones they can only look at).
			const first = worksAtRows(this.locations.data() ?? [])[0];
			if (first && !this.locationId()) this.locationId.set(first.id);
		});
	}

	fill(a: FixedAsset): void {
		this.name.set(a.name);
		this.categoryKey.set(a.categoryKey);
		this.locationId.set(a.locationId);
		this.cost.set(a.costINR);
		this.putToUseOn.set(a.putToUseOn);
		this.method.set(a.method);
		this.lifeMonths.set(a.lifeMonths);
		this.residual.set(a.residualINR);
		this.run.set(a.run);
		this.taxRatePct.set(a.taxRatePct);
		this.inputGst.set(a.inputGst);
		this.reference.set(a.reference);
		this.costLedgerId.set(a.assetLedgerId);
		this.earlier.set(a.depreciationBeforeBooksINR ?? null);
	}

	pickCostLedger(event: Select2UpdateEvent): void {
		this.costLedgerId.set(String(event.value ?? ''));
	}

	setEarlier(typed: number | string | null): void {
		this.earlier.set(typed === null || typed === '' ? null : +typed);
	}

	/** A kind's presets: life in months, the residual at the suggested %, and the tax block rate. */
	pickCategory(key: string): void {
		this.categoryKey.set(key);
		const preset = this.categories.data()?.categories.find((c) => c.key === key);
		if (!preset) return;
		this.lifeMonths.set(preset.lifeYears * 12);
		this.taxRatePct.set(preset.taxRatePct);
		this.suggestResidual();
	}

	setCost(value: number): void {
		this.cost.set(value);
		this.suggestResidual();
	}

	/** The residual value the asset rules suggest, once they are read; until then the box keeps what it holds. */
	private suggestResidual(): void {
		const percent = this.categories.data()?.residualPercent;
		if (percent !== undefined) this.residual.set(Math.round(this.cost() * percent) / 100);
	}

	private async run$(work: () => Promise<unknown>, done: string): Promise<boolean> {
		this.busy.set(true);
		try {
			await work();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all });
			return true;
		} catch (error) {
			this.notifier.showError(assetProblem(this.transloco, error));
			return false;
		} finally {
			this.busy.set(false);
		}
	}

	async save(): Promise<void> {
		if (this.opened.waiting()) return;
		const fields = {
			name: this.name().trim(),
			categoryKey: this.categoryKey(),
			locationId: this.locationId(),
			method: this.method(),
			lifeMonths: this.lifeMonths(),
			residualINR: this.residual(),
			run: this.run(),
			taxRatePct: this.taxRatePct(),
			inputGst: this.inputGst(),
			reference: this.reference().trim(),
		};
		const a = this.asset.data();
		const costLedgerId = this.asksCostLedger() ? this.costLedgerId() || undefined : undefined;
		const earlier = this.olderThan() && !this.earlierUsed() ? this.earlier() : null;
		const ok = await this.run$(
			() =>
				a
					? firstValueFrom(
							this.gateway.update(a.id, {
								...fields,
								...(earlier === null ? {} : { depreciationBeforeBooksINR: earlier }),
								...(costLedgerId ? { assetLedgerId: costLedgerId } : {}),
								version: a.version,
							}),
						)
					: firstValueFrom(
							this.gateway.create({
								...fields,
								requestKey: this.key,
								costINR: this.cost(),
								putToUseOn: this.putToUseOn(),
								...(earlier === null ? {} : { depreciationBeforeBooksINR: earlier }),
								acquisition:
									this.acquisition() === 'post'
										? { kind: 'post', ledgerId: this.ledgerId() }
										: { kind: 'books', ...(costLedgerId ? { ledgerId: costLedgerId } : {}) },
							}),
						),
			'assets_saved',
		);
		if (ok) void this.router.navigate(['/accounts/assets']);
	}

	/** The purchase posted from here turned round, and the asset out of the register, once nothing stands on it. */
	async undoPurchase(a: FixedAsset): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'assets_purchase_undo_title',
			body: 'assets_purchase_undo_body',
			params: { tag: a.tag },
			act: (reason) => firstValueFrom(this.gateway.undoPurchase(a.id, { reason, version: a.version })),
		});
		if (!done) return;
		this.notifier.showSuccess(this.transloco.translate('assets_purchase_undone'));
		await Promise.all([
			this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all }),
			this.queries.invalidateQueries({ queryKey: ['accounts'] }),
		]);
		void this.router.navigate(['/accounts/assets']);
	}
}
