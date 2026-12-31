import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import {
	COMMISSION_KEY,
	CommissionGateway,
	commissionProblemText,
	injectCommissionRuleSetsQuery,
	injectCommissionWhereQuery,
} from '@core/commission/commission.gateway';
import { dateWords } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { AdminCommissionRuleSetRow } from '@saha-textile/contracts';

type Filter = 'all' | 'own' | 'premade' | 'drafts';

/** A rule set's name: a pre-made one in the reader's language, the business's own as it was typed. */
export function commissionRuleSetNameKey(ruleSet: { kind: string; premadeKey: string | null }): string | null {
	return ruleSet.kind === 'premade' && ruleSet.premadeKey ? `scm_premade_${ruleSet.premadeKey}` : null;
}

/**
 * Settings › Commission rules (Salesman and commission brief, picture b1): the commission rule sets. Pre-made sets are
 * locked (View, Make a copy); the business's own can be edited, copied, and deleted while no shop or exception uses
 * them. Saving a draft needs Prepare payroll (payroll.edit); making active and deleting need Pay payroll
 * (payroll.post, S13). While Sales commission is off the page says so, and rule sets can still be prepared (R3-6).
 */
@Component({
	selector: 'app-commission-rule-sets',
	templateUrl: './commission-rule-sets.html',
	imports: [NgTemplateOutlet, PageWrapper, ReadFailed, RouterLink, TranslocoModule],
})
export class CommissionRuleSets {
	private readonly gateway = inject(CommissionGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);

	readonly query = injectCommissionRuleSetsQuery();
	readonly where = injectCommissionWhereQuery();
	/** Sales commission's business switch is off (each page says so, R3-6); unknown until read. */
	readonly off = computed(() => this.where.data()?.settings.enabled === false);
	readonly filter = signal<Filter>('all');
	readonly filters: Filter[] = ['all', 'own', 'premade', 'drafts'];
	readonly canDraft = computed(() => {
		const has = this.auth.permissions();
		return has.includes('payroll.edit') || has.includes('payroll.post');
	});
	readonly canPost = computed(() => this.auth.permissions().includes('payroll.post'));
	readonly nameKey = commissionRuleSetNameKey;

	private readonly matches: Record<Filter, (row: AdminCommissionRuleSetRow) => boolean> = {
		all: () => true,
		own: (row) => row.ruleSet.kind === 'own',
		premade: (row) => row.ruleSet.kind === 'premade',
		drafts: (row) => row.ruleSet.activeVersion === null,
	};
	readonly rows = computed(() => (this.query.data() ?? []).filter(this.matches[this.filter()]));

	count(filter: Filter): number | '—' {
		return this.query.data()?.filter(this.matches[filter]).length ?? '—';
	}

	inUse(row: AdminCommissionRuleSetRow): boolean {
		return row.usage.locationIds.length > 0 || row.usage.exceptionIds.length > 0;
	}

	/** The shops using it, one to a line, then how many exceptions; nothing when unused. */
	whereUsed(row: AdminCommissionRuleSetRow): string[] {
		const lines = [...row.usedAt];
		if (row.usage.exceptionIds.length)
			lines.push(this.transloco.translate('ship_used_exceptions', { count: row.usage.exceptionIds.length }));
		return lines;
	}

	/** "2 May · Moulik": the day it was last saved and who saved it. */
	edited(row: AdminCommissionRuleSetRow): string {
		if (row.ruleSet.kind === 'premade' || !row.ruleSet.updatedAt) return '—';
		const day = dateWords(
			new Date(row.ruleSet.updatedAt).toLocaleDateString('en-IN', {
				timeZone: 'Asia/Kolkata',
				day: 'numeric',
				month: 'short',
			}),
		);
		const who = row.updatedByName?.trim().split(/\s+/)[0];
		return who ? `${day} · ${who}` : day;
	}

	/** Whether this person edits the set (its own, and they may save drafts) or only views it. */
	edits(row: AdminCommissionRuleSetRow): boolean {
		return row.ruleSet.kind === 'own' && this.canDraft();
	}

	async copy(row: AdminCommissionRuleSetRow): Promise<void> {
		const key = commissionRuleSetNameKey(row.ruleSet);
		const name = key ? this.transloco.translate(key) : row.ruleSet.name;
		try {
			const copy = await firstValueFrom(
				this.gateway.create(
					{
						name: this.transloco.translate('ship_copy_name', { name }).slice(0, 80),
						description: row.ruleSet.description,
						use: row.ruleSet.use,
						copyFromId: row.ruleSet.id,
					},
					row.ruleSet.id,
				),
			);
			void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			void this.router.navigate(['/setting/commission-rules', copy.ruleSet.id]);
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
		}
	}

	/** A set a shop or an exception uses can't be deleted: the button says so instead of asking. */
	async remove(row: AdminCommissionRuleSetRow): Promise<void> {
		if (this.inUse(row)) {
			this.notifier.showError(this.transloco.translate('ship_err_rule_set_in_use'));
			return;
		}
		const yes = await askConfirm(this.modals, {
			icon: 'ri-delete-bin-line',
			title: 'ship_delete_rule_set_title',
			body: 'scm_delete_rule_set_body',
			params: { name: row.ruleSet.name },
			yes: 'delete',
			danger: true,
		});
		if (!yes) return;
		this.gateway.remove(row.ruleSet.id, row.ruleSet.revision).subscribe({
			next: () => {
				this.notifier.showSuccess(this.transloco.translate('ship_rule_set_deleted'));
				void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			},
			error: (error: unknown) => this.notifier.showError(commissionProblemText(error, this.transloco)),
		});
	}
}
