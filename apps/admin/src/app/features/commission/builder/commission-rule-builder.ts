import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import {
	Component,
	DestroyRef,
	TemplateRef,
	computed,
	effect,
	inject,
	signal,
	untracked,
	viewChild,
	viewChildren,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule, NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { validateCommissionRuleSet } from '@saha-textile/core-domain/commission';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { Subject, catchError, debounceTime, firstValueFrom, forkJoin, map, of, switchMap } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import {
	commissionFieldKey,
	duplicateCommissionStep,
	hasCommissionResult,
	newAdjust,
	newStep,
} from '@core/commission/blocks';
import { CommissionPicks } from '@core/commission/commission-picks';
import {
	COMMISSION_KEY,
	COMMISSION_KEYS,
	COMMISSION_STALE_MS,
	CommissionGateway,
	commissionProblemText,
	injectCommissionWhereQuery,
} from '@core/commission/commission.gateway';
import { commissionPlainWords } from '@core/commission/plain-words';
import { PickNames } from '@core/picks/pick-names';
import { shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { askAgain, openedByQuery } from '@core/state/opened-record';
import { UnsavedChanges } from '@core/unsaved/unsaved-changes';
import { CategoryService } from '@data-access/services/category.service';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPhone } from '@features/media/file-manager/fm-phone';
import { commissionMoney } from '@features/payroll/commission-page';
import { askConfirm } from '@features/purchasing/shared/popups';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import { type CrbLists } from './crb-group';
import { CrbNode } from './crb-node';
import { CrbTry } from './crb-try';
import { commissionRuleSetNameKey } from '../rule-sets/commission-rule-sets';

import type {
	CommissionAdjust,
	CommissionIssueView,
	CommissionRuleSetBody,
	CommissionRuleSetUse,
	CommissionStep,
	CommissionTestSale,
	CommissionTestSaleChange,
} from '@saha-textile/contracts';

/** How many earlier versions of the blocks Undo can go back through. */
const HISTORY = 50;
/** A rule set holds this many steps at most (the contract's limit). */
const MAX_STEPS = 5;
const BLANK: CommissionRuleSetBody = {
	steps: [],
	combine: 'sum',
	adjust: [],
	leavesOut: { saleEventPieces: false, discountAbovePercent: null },
	inForce: { from: null, to: null },
};
/** The checks commission words itself: its own, and the one whose shared words speak of a shipping charge. */
const OWN_ISSUES: ReadonlySet<string> = new Set([
	'branch_no_result',
	'pay_days_missing',
	'round_down_zero',
	'in_force_backwards',
]);

/**
 * Settings › Commission rules › a rule set (Salesman and commission brief, pictures c1 and c2; owner 23 Dec 2026): the
 * commission rule builder. Its card holds the name, which sales it is for, what earns nothing, the dates it is in
 * force and its status. The blocks are the shared rule builder's (decision S1), in its own `srb-` look: for each line
 * on the bill, if this, then that percentage or amount and when it is paid, otherwise that; combine the lines; adjust
 * the bill's total. The right column tries the blocks on a sale of real products, keeps saved test sales that must
 * still give their amount before a new version goes live, and writes the rule set out in plain words.
 *
 * Pre-made rule sets open read only with "Make a copy"; on a phone every rule set opens read only. Saving a draft
 * needs Prepare payroll (payroll.edit) or Pay payroll; "Save and make active" needs Pay payroll (payroll.post, S13).
 */
@Component({
	selector: 'app-commission-rule-builder',
	templateUrl: './commission-rule-builder.html',
	// The builder's block layout is the shipping rule builder's own stylesheet: one look for both (decision S1).
	styleUrls: ['../../shipping/builder/rule-builder.scss'],
	// The products and sale events its conditions pick from: one list source for this page's blocks.
	providers: [PickNames, CommissionPicks],
	imports: [
		DateBox,
		FormFields,
		FormsModule,
		ReadFailed,
		RecordMissing,
		RouterLink,
		TranslocoModule,
		NgbDropdownModule,
		NumberDirective,
		Select2,
		CdkDropList,
		CdkDrag,
		CdkDragHandle,
		CrbNode,
		CrbTry,
	],
})
export class CommissionRuleBuilder {
	private readonly route = inject(ActivatedRoute);
	readonly id = toSignal(this.route.paramMap.pipe(map((params) => params.get('id') ?? '')), {
		initialValue: this.route.snapshot.paramMap.get('id') ?? '',
	});

	private readonly gateway = inject(CommissionGateway);
	private readonly payroll = inject(PayrollGateway);
	private readonly categoriesService = inject(CategoryService);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);
	private readonly picks = inject(CommissionPicks);
	readonly phone = inject(FmPhone);

	private readonly has = (code: string) => this.auth.permissions().includes(code);
	readonly query = injectQuery(() => ({
		queryKey: COMMISSION_KEYS.ruleSet(this.id()),
		queryFn: () => firstValueFrom(this.gateway.ruleSet(this.id())),
		staleTime: COMMISSION_STALE_MS,
		enabled: !!this.id(),
		retry: askAgain,
	}));
	/** Nobody has the rule set in the address: the page says so in place of the builder. */
	readonly opened = openedByQuery(() => true, this.query);
	readonly where = injectCommissionWhereQuery();
	/** The lists a condition's value is picked from; each is read only by someone who may read it elsewhere. */
	private readonly categoryRows = injectQuery(() => ({
		queryKey: ['commission', 'category-rows'],
		queryFn: () => firstValueFrom(this.categoriesService.getCategoryRows()),
		staleTime: COMMISSION_STALE_MS,
		enabled: this.has('category.index'),
	}));
	private readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.payroll.employees()),
		enabled: this.has('accounts.index'),
	}));

	readonly name = signal('');
	readonly description = signal('');
	readonly use = signal<CommissionRuleSetUse>('counter');
	readonly body = signal<CommissionRuleSetBody>(BLANK);
	readonly testSales = signal<CommissionTestSale[]>([]);
	readonly revision = signal(0);
	readonly dirty = signal(false);
	readonly busy = signal(false);
	private readonly past = signal<CommissionRuleSetBody[]>([]);
	private readonly future = signal<CommissionRuleSetBody[]>([]);
	readonly changes = signal<CommissionTestSaleChange[]>([]);
	private readonly changesPopup = viewChild<TemplateRef<unknown>>('changesPopup');
	private readonly versionsPopup = viewChild<TemplateRef<unknown>>('versionsPopup');
	private openPopup: NgbModalRef | null = null;
	/** The revision the editor last loaded, so a refetch never overwrites unsaved edits. */
	private loaded = -1;

	readonly uses: CommissionRuleSetUse[] = ['counter', 'adminOrders', 'both'];
	readonly adjustKinds: CommissionAdjust['kind'][] = ['maximum', 'minimum', 'roundDown'];
	readonly maxSteps = MAX_STEPS;
	readonly money = commissionMoney;
	readonly day = shortDate;
	readonly dayTime = shortDateTime;

	readonly detail = computed(() => this.query.data() ?? null);
	readonly premade = computed(() => this.detail()?.ruleSet.kind === 'premade');
	readonly canDraft = computed(() => this.has('payroll.edit') || this.has('payroll.post'));
	readonly canActivate = computed(() => this.has('payroll.post'));
	readonly readOnly = computed(() => this.premade() || !this.canDraft() || this.phone.is());
	/** Sales commission's business switch is off (each page says so, R3-6); unknown until read. */
	readonly off = computed(() => this.where.data()?.settings.enabled === false);
	/** The set's own name; a pre-made one reads in the reader's language. */
	readonly shownName = computed(() => {
		const ruleSet = this.detail()?.ruleSet;
		const key = ruleSet ? commissionRuleSetNameKey(ruleSet) : null;
		return key ? this.transloco.translate(key) : this.name();
	});

	readonly lists = computed<CrbLists>(() => ({
		categories: (this.categoryRows.data() ?? []).map((row) => ({
			value: row.id,
			label: row.path ?? row.name['en'] ?? row.id,
		})),
		shops: this.shopOptions(),
		designations: (this.where.data()?.designations ?? []).map((d) => ({ value: d, label: d })),
		people: (this.employees.data() ?? []).map((e) => ({
			value: e.id,
			label: [e.name, e.code].filter((part) => !!part).join(' · '),
		})),
	}));
	readonly shopOptions = computed<Select2Option[]>(() =>
		(this.where.data()?.shops ?? []).map((shop) => ({ value: shop.locationId, label: shop.name })),
	);
	readonly combineOptions = computed<Select2Option[]>(() =>
		(['sum', 'highest'] as const).map((value) => ({
			value,
			label: this.transloco.translate(`scm_combine_${value}`),
		})),
	);
	readonly scopeOptions = computed<Select2Option[]>(() => [
		{ value: 'eachLine', label: this.transloco.translate('scm_scope_eachLine') },
	]);

	readonly check = computed(() => validateCommissionRuleSet(this.body()));
	readonly errors = computed(() => this.check().issues.filter((issue) => issue.severity === 'error'));
	readonly warnings = computed(() => this.check().issues.filter((issue) => issue.severity === 'warning'));
	readonly errorIds = computed(() => new Set(this.errors().map((issue) => issue.blockId)));
	/** The days of the version in force now: they stay good while nobody changes them. */
	readonly live = computed(
		() => this.detail()?.versions.find(({ version }) => version === this.detail()?.ruleSet.activeVersion)?.inForce,
	);
	private readonly dateBoxes = viewChildren(DateBox);
	/** A day that can't be used says so under its box. A draft may keep it; no version goes live with it. */
	readonly dayRefused = computed(() => this.dateBoxes().some((box) => box.invalid()));
	readonly hasResult = computed(() => hasCommissionResult(this.body()));
	readonly canUndo = computed(() => this.past().length > 0);
	readonly canRedo = computed(() => this.future().length > 0);
	readonly words = computed(() => {
		const lists = this.lists();
		const names = new Map(
			[...lists.categories, ...lists.shops, ...lists.people].map((o) => [String(o.value), o.label] as const),
		);
		return commissionPlainWords(
			this.body(),
			(key, params) => this.transloco.translate(key, params),
			// A product or a sale event reads by its name, or by the words that stand for it while it has none.
			(field, value) => names.get(value) ?? (this.picks.kindOf(field) ? this.picks.nameOf(value) : value),
			(iso) => shortDate(iso),
		);
	});
	/** "used at Madhyamgram shop", "used by 2 exception(s)" or "not used yet", after the active version. */
	readonly usageWords = computed(() => {
		const detail = this.detail();
		if (detail?.usedAt.length)
			return this.transloco.translate('scm_status_used_at', { shops: detail.usedAt.join(', ') });
		if (detail?.usage.exceptionIds.length)
			return this.transloco.translate('ship_status_used_exceptions', {
				count: String(detail.usage.exceptionIds.length),
			});
		return this.transloco.translate('ship_status_not_used');
	});

	/** What each saved test sale gives with the blocks as they stand (null: it can't be worked out). */
	readonly testSaleNow = signal<Record<string, number | null>>({});
	private readonly recheck = new Subject<{ body: CommissionRuleSetBody; sales: CommissionTestSale[] }>();

	constructor() {
		// Reload or close with unsaved blocks: the browser asks first (the builder is not a form).
		inject(DestroyRef).onDestroy(inject(UnsavedChanges).register(() => this.dirty()));
		// The products and sale events the blocks name stay in their dropdowns, each under its own name.
		effect(() => {
			const body = this.body();
			untracked(() => this.picks.follow(body));
		});
		const sub = this.recheck
			.pipe(
				debounceTime(500),
				switchMap(({ body, sales }) => {
					const shop = String(this.shopOptions()[0]?.value ?? '');
					const tries = sales
						.map((sale) => ({ sale, locationId: sale.locationId ?? shop }))
						.filter((t) => !!t.locationId);
					if (tries.length === 0) return of({});
					return forkJoin(
						tries.map(({ sale, locationId }) =>
							this.gateway
								.tryIt({
									body,
									locationId,
									saleDate: sale.saleDate ?? todayInIndia(),
									employeeId: sale.employeeId,
									lines: sale.lines,
									paidBy: ['cash'],
									buyerHasGstin: false,
								})
								.pipe(
									map(
										(result) =>
											[sale.id, result.status === 'worked' ? result.totalINR : null] as const,
									),
									catchError(() => of([sale.id, null] as const)),
								),
						),
					).pipe(map((pairs) => Object.fromEntries(pairs) as Record<string, number | null>));
				}),
			)
			.subscribe((now) => this.testSaleNow.set(now));
		inject(DestroyRef).onDestroy(() => sub.unsubscribe());
		effect(() => {
			// The shops are read again here so a test sale with no shop of its own waits for the list. Someone who may
			// only read the rule sets can't try a sale, so their saved test sales show what they should be, not "now".
			this.shopOptions();
			if (this.canDraft()) this.recheck.next({ body: this.body(), sales: this.testSales() });
		});
		effect(() => {
			const detail = this.detail();
			if (!detail || detail.ruleSet.revision === this.loaded) return;
			untracked(() => {
				if (this.dirty()) return;
				this.loaded = detail.ruleSet.revision;
				this.name.set(detail.ruleSet.name);
				this.description.set(detail.ruleSet.description);
				this.use.set(detail.ruleSet.use);
				this.body.set(structuredClone(detail.ruleSet.draft));
				this.testSales.set(structuredClone(detail.ruleSet.testSales));
				this.revision.set(detail.ruleSet.revision);
				this.past.set([]);
				this.future.set([]);
			});
		});
	}

	/** Every edit of the blocks goes through here, so Undo can step back through it. */
	edit(next: CommissionRuleSetBody): void {
		this.past.update((past) => [...past.slice(-HISTORY + 1), this.body()]);
		this.future.set([]);
		this.body.set(next);
		this.dirty.set(true);
	}

	undo(): void {
		const past = this.past();
		const previous = past[past.length - 1];
		if (!previous) return;
		this.future.update((future) => [this.body(), ...future]);
		this.past.set(past.slice(0, -1));
		this.body.set(previous);
		this.dirty.set(true);
	}

	redo(): void {
		const [next, ...rest] = this.future();
		if (!next) return;
		this.past.update((past) => [...past, this.body()]);
		this.future.set(rest);
		this.body.set(next);
		this.dirty.set(true);
	}

	touch(): void {
		this.dirty.set(true);
	}

	patchBody(change: Partial<CommissionRuleSetBody>): void {
		this.edit({ ...this.body(), ...change });
	}

	/** "Pieces sold more than … % below MRP": ticked with no number yet starts empty; unticked is no limit. */
	readonly discountLimitOn = signal(false);
	private readonly showDiscountLimit = effect(() => {
		if (this.body().leavesOut.discountAbovePercent !== null) untracked(() => this.discountLimitOn.set(true));
	});

	setDiscountLimitOn(on: boolean): void {
		this.discountLimitOn.set(on);
		if (!on && this.body().leavesOut.discountAbovePercent !== null)
			this.patchBody({ leavesOut: { ...this.body().leavesOut, discountAbovePercent: null } });
	}

	setDiscountLimit(value: unknown): void {
		const n = Number(value);
		const percent = value === '' || value === null || !Number.isFinite(n) ? null : Math.min(100, Math.max(0, n));
		this.patchBody({ leavesOut: { ...this.body().leavesOut, discountAbovePercent: percent } });
	}

	setInForce(side: 'from' | 'to', day: string): void {
		this.patchBody({ inForce: { ...this.body().inForce, [side]: day || null } });
	}

	setStep(index: number, change: Partial<CommissionStep>): void {
		this.patchBody({ steps: this.body().steps.map((step, i) => (i === index ? { ...step, ...change } : step)) });
	}

	addStep(): void {
		if (this.body().steps.length < MAX_STEPS) this.patchBody({ steps: [...this.body().steps, newStep()] });
	}

	duplicate(index: number): void {
		const steps = [...this.body().steps];
		const step = steps[index];
		if (!step || steps.length >= MAX_STEPS) return;
		steps.splice(index + 1, 0, duplicateCommissionStep(step));
		this.patchBody({ steps });
	}

	removeStep(index: number): void {
		this.patchBody({ steps: this.body().steps.filter((_, i) => i !== index) });
	}

	drop(event: CdkDragDrop<CommissionStep[]>): void {
		if (event.previousIndex === event.currentIndex) return;
		const steps = [...this.body().steps];
		moveItemInArray(steps, event.previousIndex, event.currentIndex);
		this.patchBody({ steps });
	}

	addAdjust(kind: CommissionAdjust['kind']): void {
		this.patchBody({ adjust: [...this.body().adjust, newAdjust(kind)] });
	}

	setAdjustValue(index: number, value: unknown): void {
		const n = Number(value);
		const amount = value === '' || value === null || !Number.isFinite(n) ? null : n;
		this.patchBody({
			adjust: this.body().adjust.map((a, i) =>
				i !== index ? a : a.kind === 'roundDown' ? { ...a, to: amount } : { ...a, amount },
			),
		});
	}

	adjustValue(adjust: CommissionAdjust): number | null {
		return adjust.kind === 'roundDown' ? adjust.to : adjust.amount;
	}

	removeAdjust(index: number): void {
		this.patchBody({ adjust: this.body().adjust.filter((_, i) => i !== index) });
	}

	/** The number on each box: the steps in order, then Combine the lines, then Adjust the total. */
	combineNumber(): number {
		return this.body().steps.length + 1;
	}

	issueText(issue: CommissionIssueView): string {
		const params: Record<string, string> = {};
		for (const [key, value] of Object.entries(issue.params ?? {})) params[key] = String(value);
		if (params['field']) params['field'] = this.transloco.translate(commissionFieldKey(params['field']));
		const step = issue.stepId ? this.body().steps.findIndex((s) => s.id === issue.stepId) : -1;
		const where = step >= 0 ? this.transloco.translate('ship_issue_in_step', { number: String(step + 1) }) : '';
		// The decision tree's checks are the shared builder's and read in its words; commission words its own.
		const prefix = OWN_ISSUES.has(issue.code) ? 'scm_issue_' : 'ship_issue_';
		return `${where}${this.transloco.translate(`${prefix}${issue.code}`, params)}`;
	}

	addTestSale(sale: CommissionTestSale): void {
		this.testSales.update((sales) => [...sales, sale]);
		this.dirty.set(true);
		this.notifier.showSuccess(this.transloco.translate('scm_test_sale_added'));
	}

	removeTestSale(id: string): void {
		this.testSales.update((sales) => sales.filter((sale) => sale.id !== id));
		this.dirty.set(true);
	}

	/** Saves the working copy; resolves true when it was saved. */
	async save(quiet = false): Promise<boolean> {
		if (this.busy() || this.readOnly()) return false;
		this.busy.set(true);
		try {
			const saved = await firstValueFrom(
				this.gateway.save(this.id(), {
					name: this.name().trim(),
					description: this.description().trim(),
					use: this.use(),
					draft: this.body(),
					testSales: this.testSales(),
					revision: this.revision(),
				}),
			);
			this.dirty.set(false);
			this.loaded = saved.ruleSet.revision;
			this.revision.set(saved.ruleSet.revision);
			this.queryClient.setQueryData(COMMISSION_KEYS.ruleSet(this.id()), saved);
			void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			if (!quiet) {
				const key = saved.ruleSet.activeVersion === null ? 'scm_draft_saved_inactive' : 'scm_draft_saved';
				this.notifier.showSuccess(this.transloco.translate(key));
			}
			return true;
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
			return false;
		} finally {
			this.busy.set(false);
		}
	}

	/** Saves, then makes the saved copy the new active version. */
	async activate(accept: CommissionTestSaleChange[] = []): Promise<void> {
		if (!this.check().canActivate || this.dayRefused() || !this.canActivate()) return;
		if (this.dirty() && !(await this.save(true))) return;
		this.busy.set(true);
		try {
			const result = await firstValueFrom(
				this.gateway.activate(this.id(), {
					revision: this.revision(),
					acceptChanges: accept
						.filter((c) => c.toINR !== null)
						.map((c) => ({ testSaleId: c.testSaleId, toINR: c.toINR as number })),
				}),
			);
			if (result.outcome === 'activated') {
				this.openPopup?.close();
				this.accepted.set(null);
				this.loaded = -1;
				this.dirty.set(false);
				this.queryClient.setQueryData(COMMISSION_KEYS.ruleSet(this.id()), result.detail);
				void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
				this.notifier.showSuccess(
					this.transloco.translate('ship_activated', { version: String(result.version) }),
				);
			} else if (result.outcome === 'testSalesChanged') {
				this.changes.set(result.changes);
				const popup = this.changesPopup();
				if (popup)
					this.openPopup = this.modals.open(popup, {
						centered: true,
						size: 'lg',
						windowClass: 'theme-modal',
						ariaLabelledBy: 'scm_changes_title',
					});
			} else {
				this.notifier.showError(this.transloco.translate('ship_fix_first'));
			}
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	/** Saved test sales whose amount now differs from the one accepted. */
	readonly changedSales = computed(() => {
		const now = this.testSaleNow();
		return this.testSales().filter((sale) => {
			const amount = now[sale.id];
			return amount !== undefined && amount !== sale.expectedINR;
		});
	});
	readonly changesAllWorked = computed(() =>
		this.changedSales().every((sale) => typeof this.testSaleNow()[sale.id] === 'number'),
	);
	/** New amounts accepted with "Accept new amounts", sent when the version is made active. */
	readonly accepted = signal<CommissionTestSaleChange[] | null>(null);

	/** An accepted list is for the blocks it was accepted against; any edit asks again. */
	private readonly forgetAccepted = effect(() => {
		this.body();
		this.testSales();
		untracked(() => this.accepted.set(null));
	});

	acceptNewAmounts(): void {
		const now = this.testSaleNow();
		this.accepted.set(
			this.changedSales().map((sale) => ({
				testSaleId: sale.id,
				name: sale.name,
				fromINR: sale.expectedINR,
				toINR: now[sale.id] ?? null,
			})),
		);
	}

	/** "Make version N active?": the theme's confirmation, naming how the saved test sales stand. */
	async confirmActivate(): Promise<void> {
		const detail = this.detail();
		if (!detail || !this.check().canActivate || this.dayRefused()) return;
		const changed = this.changedSales();
		const accepted = this.accepted();
		if (changed.length > 0 && !accepted) {
			// Not accepted yet: the server lists the changes and asks for them (the changes pop-up).
			await this.activate();
			return;
		}
		const version = Math.max(0, ...detail.versions.map((v) => v.version)) + 1;
		const count = this.testSales().length;
		const line =
			changed.length === 0
				? this.transloco.translate(count ? 'scm_all_sales_match' : 'scm_no_sales_to_check', {
						count: String(count),
					})
				: this.transloco.translate('scm_sales_accepted', { count: String(changed.length) });
		const yes = await askConfirm(this.modals, {
			icon: 'ri-refresh-line',
			title: 'ship_make_active_title',
			body: 'scm_make_active_body',
			params: { version },
			yes: 'ship_make_active',
			cancel: 'ship_not_yet',
			items: [line],
		});
		if (yes) await this.activate(accepted ?? []);
	}

	/** Whether every changed test sale can be accepted (each still works out). */
	readonly changesAcceptable = computed(() => this.changes().every((change) => change.toINR !== null));

	showVersions(): void {
		const popup = this.versionsPopup();
		if (popup)
			this.modals.open(popup, {
				centered: true,
				windowClass: 'theme-modal',
				ariaLabelledBy: 'scm_versions_title',
			});
	}

	/** Pre-made rule sets are copied, then edited. */
	async makeCopy(): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		try {
			const copy = await firstValueFrom(
				this.gateway.create({
					name: this.transloco.translate('ship_copy_name', { name: this.shownName() }).slice(0, 80),
					description: detail.ruleSet.description,
					use: detail.ruleSet.use,
					copyFromId: detail.ruleSet.id,
				}),
			);
			void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			void this.router.navigate(['/setting/commission-rules', copy.ruleSet.id]);
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
		}
	}
}
