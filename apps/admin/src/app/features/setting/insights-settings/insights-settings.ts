import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { INSIGHTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { INSIGHT_TABS } from '@core/insights/insights-constants';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { shortDateTime, ShortDateTimePipe } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';

import type {
	InsightAccessResponse,
	InsightDemandWeights,
	InsightSeason,
	InsightSettings,
	InsightTab,
	SaveInsightSettingsRequest,
} from '@saha-textile/contracts';

export const DEMAND_PARTS: ReadonlyArray<keyof InsightDemandWeights> = [
	'faster',
	'hearts',
	'searches',
	'alerts',
	'soldOut',
];
export const KIND_LEVELS = [1, 2, 3, 4] as const;
/** The Administrator sees every tab and is not listed. */
export const ADMINISTRATOR_KEY = 'administrator';

/** A new season's id. */
export function seasonId(now: number): string {
	return `season-${now.toString(36)}`;
}

/** The settings as the save sends them. */
export function settingsRequest(settings: InsightSettings): SaveInsightSettingsRequest {
	return {
		seasons: settings.seasons,
		attributeRoles: settings.attributeRoles,
		kindLevel: settings.kindLevel,
		demandWeights: settings.demandWeights,
		packingPerOrder: settings.packingPerOrder,
		tabAccess: settings.tabAccess,
		revision: settings.revision,
	};
}

/**
 * Settings › Insights (brief "Genuinely custom" 10): the festival seasons, which product attributes are
 * Fabric, Colour and Occasion, which level of the category tree is a "kind", the demand-score weights,
 * packing cost per order, and which Insights tabs each role may open. A save made over someone else's
 * newer change is refused, naming who saved and when. Rebuild fills the summaries again from all orders.
 */
@Component({
	selector: 'app-insights-settings',
	imports: [TranslocoModule, PageWrapper, LanguageSwitch, ShortDateTimePipe],
	templateUrl: './insights-settings.html',
})
export class InsightsSettingsPage {
	private readonly gateway = inject(InsightsGateway);
	private readonly roles = inject(AdminRolesGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly client = inject(QueryClient);

	readonly locales = inject(ActiveLanguages).list();
	readonly tabsList = INSIGHT_TABS;
	readonly parts = DEMAND_PARTS;
	readonly levels = KIND_LEVELS;
	readonly locale = signal('en');
	readonly draft = signal<InsightSettings | null>(null);
	readonly saving = signal(false);
	readonly rebuilding = signal(false);
	readonly stale = signal<string | null>(null);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly access = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.access,
		queryFn: () => firstValueFrom(this.gateway.access()),
	}));
	readonly roleList = injectQuery(() => ({
		queryKey: ['admin-roles'],
		queryFn: () => firstValueFrom(this.roles.list()),
	}));

	readonly attributes = computed(() => {
		const lang = this.lang();
		return (this.access.data()?.attributes ?? []).map((attribute) => ({
			code: attribute.code,
			name: attribute.name[lang] || attribute.name.en,
		}));
	});

	/** Roles other than the Administrator, who always sees everything. */
	readonly otherRoles = computed(() =>
		(this.roleList.data()?.items ?? []).filter((role) => role.key !== ADMINISTRATOR_KEY),
	);

	constructor() {
		effect(() => {
			const settings = this.access.data()?.settings;
			if (settings && !untracked(this.draft)) this.draft.set(structuredClone(settings));
		});
	}

	private change(update: (settings: InsightSettings) => InsightSettings): void {
		const draft = this.draft();
		if (draft) this.draft.set(update(draft));
	}

	addSeason(): void {
		const today = istDay(new Date());
		this.change((settings) => ({
			...settings,
			seasons: [...settings.seasons, { id: seasonId(Date.now()), name: { en: '' }, from: today, to: today }],
		}));
	}

	removeSeason(id: string): void {
		this.change((settings) => ({ ...settings, seasons: settings.seasons.filter((season) => season.id !== id) }));
	}

	setSeason(id: string, change: Partial<InsightSeason>): void {
		this.change((settings) => ({
			...settings,
			seasons: settings.seasons.map((season) => (season.id === id ? { ...season, ...change } : season)),
		}));
	}

	setSeasonName(season: InsightSeason, text: string): void {
		this.setSeason(season.id, { name: { ...season.name, [this.locale()]: text } });
	}

	setRole(role: 'fabric' | 'colour' | 'occasion', code: string): void {
		this.change((settings) => ({
			...settings,
			attributeRoles: { ...settings.attributeRoles, [role]: code || null },
		}));
	}

	setNumber(field: 'kindLevel' | 'packingPerOrder', value: string): void {
		const number = Number(value);
		if (Number.isFinite(number)) this.change((settings) => ({ ...settings, [field]: number }));
	}

	setWeight(part: keyof InsightDemandWeights, value: string): void {
		const number = Math.max(0, Math.min(100, Number(value) || 0));
		this.change((settings) => ({ ...settings, demandWeights: { ...settings.demandWeights, [part]: number } }));
	}

	hasTab(roleId: string, tab: InsightTab): boolean {
		return (
			this.draft()
				?.tabAccess.find((entry) => entry.roleId === roleId)
				?.tabs.includes(tab) ?? false
		);
	}

	toggleTab(roleId: string, tab: InsightTab): void {
		this.change((settings) => {
			const entry = settings.tabAccess.find((item) => item.roleId === roleId);
			const tabs = entry?.tabs.includes(tab)
				? entry.tabs.filter((item) => item !== tab)
				: [...(entry?.tabs ?? []), tab];
			const others = settings.tabAccess.filter((item) => item.roleId !== roleId);
			return { ...settings, tabAccess: tabs.length ? [...others, { roleId, tabs }] : others };
		});
	}

	async save(): Promise<void> {
		const draft = this.draft();
		if (!draft) return;
		if (draft.seasons.some((season) => !season.name.en.trim())) {
			this.notifier.showError(this.transloco.translate('ins_season_name_needed'));
			return;
		}
		this.saving.set(true);
		this.stale.set(null);
		try {
			const saved = await firstValueFrom(this.gateway.saveSettings(settingsRequest(draft)));
			this.draft.set(structuredClone(saved));
			await this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.all });
			this.notifier.showSuccess(this.transloco.translate('ins_settings_saved'));
		} catch (error) {
			if (error instanceof HttpErrorResponse && error.status === 409) {
				// The refetched copy names who saved first; the query's own signal only catches up on a later tick.
				await this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.access });
				const fresh = this.client.getQueryData<InsightAccessResponse>(INSIGHT_KEYS.access)?.settings;
				this.stale.set(
					this.transloco.translate('ins_settings_stale', {
						who: fresh?.updatedBy ?? '—',
						when: shortDateTime(fresh?.updatedAt),
					}),
				);
			} else {
				this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
			}
		} finally {
			this.saving.set(false);
		}
	}

	/** Takes the newer saved settings in place of the draft. */
	reload(): void {
		const settings = this.access.data()?.settings;
		if (settings) this.draft.set(structuredClone(settings));
		this.stale.set(null);
	}

	async rebuild(): Promise<void> {
		this.rebuilding.set(true);
		try {
			const result = await firstValueFrom(this.gateway.rebuild());
			await this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.all });
			this.notifier.showSuccess(
				this.transloco.translate('ins_rebuilt', { orders: result.orders, rows: result.rows }),
			);
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES, 'ins_rebuild_failed'));
		} finally {
			this.rebuilding.set(false);
		}
	}
}
