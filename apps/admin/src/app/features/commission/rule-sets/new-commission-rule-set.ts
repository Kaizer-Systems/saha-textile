import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import {
	COMMISSION_KEY,
	CommissionGateway,
	commissionProblemText,
	injectCommissionRuleSetsQuery,
} from '@core/commission/commission.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FormFields } from '@shared/ui/form-fields/form-fields';

import type { CommissionRuleSetUse } from '@saha-textile/contracts';

/** Icons for the pre-made cards, by key. */
const ICONS: Record<string, string> = {
	'same-percent': 'ri-percent-line',
	'by-line-value': 'ri-bar-chart-horizontal-line',
};

/**
 * Settings › Commission rules › New rule set (picture b1, mark 1: "blank, or a copy of a pre-made set"): a name, which
 * sales it is for, and where to start. The copy is the business's own; the pre-made set never changes. The new set is
 * a draft until it is made active in the builder.
 */
@Component({
	selector: 'app-new-commission-rule-set',
	templateUrl: './new-commission-rule-set.html',
	imports: [PageWrapper, FormFields, FormsModule, RouterLink, TranslocoModule],
})
export class NewCommissionRuleSet {
	private readonly gateway = inject(CommissionGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);

	readonly query = injectCommissionRuleSetsQuery();
	/** The chosen card's border, as the shipping page draws it: the theme colour, 2 px. */
	readonly chosenBorder = '2px solid var(--theme-color)';
	readonly name = signal('');
	readonly use = signal<CommissionRuleSetUse>('counter');
	/** The rule set to copy; null starts blank. */
	readonly from = signal<string | null>(null);
	readonly busy = signal(false);
	readonly uses: CommissionRuleSetUse[] = ['counter', 'adminOrders', 'both'];

	readonly premades = computed(() =>
		(this.query.data() ?? []).filter((row) => row.ruleSet.kind === 'premade').map((row) => row.ruleSet),
	);

	icon(key: string | null): string {
		return (key && ICONS[key]) || 'ri-file-list-3-line';
	}

	async create(): Promise<void> {
		const name = this.name().trim();
		if (!name || this.busy()) return;
		this.busy.set(true);
		try {
			const created = await firstValueFrom(
				this.gateway.create({ name, description: '', use: this.use(), copyFromId: this.from() }),
			);
			void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
			void this.router.navigate(['/setting/commission-rules', created.ruleSet.id]);
		} catch (error) {
			this.notifier.showError(commissionProblemText(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
