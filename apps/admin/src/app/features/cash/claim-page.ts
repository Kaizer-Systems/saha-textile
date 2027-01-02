import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { cashProblem } from '@core/cash/cash-refusal';
import { CASH_KEYS, CashGateway } from '@core/cash/cash.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { revealOpened } from '@shared/utils/reveal-opened';

import { CLAIM_PILL } from './claims-list';

import type { ClaimPayBack, ExpenseClaim } from '@saha-textile/contracts';

/**
 * O12: one expense claim, its head, amount, what for and bill; a manager approves it with how it is paid back (from a
 * petty cash box, with the next salary, or by bank) or rejects it with why. The card on the right says what approval
 * does to the books and to payroll. One approved to go with a salary can still be paid back from petty cash or by bank
 * until a payroll takes it.
 */
@Component({
	selector: 'app-cash-claim-page',
	imports: [ActsAtDirective, PageWrapper, TranslocoModule, FormsModule, Select2, Select2OptionDirective],
	templateUrl: './claim-page.html',
})
export class CashClaimPage {
	private readonly gateway = inject(CashGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	// The route is always ':id'.
	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') as string)), {
		initialValue: '',
	});
	readonly ways = computed<ClaimPayBack[]>(() =>
		this.waitsForPay() ? ['petty', 'bank'] : ['petty', 'salary', 'bank'],
	);
	readonly pill = CLAIM_PILL;
	readonly inr = (paise: number) => rupees(paise);
	readonly day = shortDate;
	readonly payBack = signal<ClaimPayBack>('salary');
	readonly boxId = signal('');
	readonly bankId = signal('');
	readonly reason = signal('');
	readonly rejecting = signal(false);
	readonly busy = signal(false);

	readonly claim = injectQuery(() => ({
		queryKey: CASH_KEYS.claim(this.id()),
		queryFn: () => firstValueFrom(this.gateway.claim(this.id())),
		enabled: !!this.id(),
	}));
	readonly choices = injectQuery(() => ({
		queryKey: CASH_KEYS.choices,
		queryFn: () => firstValueFrom(this.gateway.choices()),
	}));
	/** Petty boxes at the claim's location. */
	readonly boxes = computed(() =>
		(this.choices.data()?.boxes ?? []).filter((b) => b.locationId === this.claim.data()?.locationId),
	);
	/** Approved to go with a salary that no payroll has taken yet. */
	readonly waitsForPay = computed(() => {
		const claim = this.claim.data();
		return claim?.status === 'approved' && claim.payBack === 'salary' && !claim.payrollRunId;
	});
	/** A manager's step, never on a claim of one's own or one entered for somebody else, unless an Administrator's. */
	private readonly mayDecide = computed(() => {
		const claim = this.claim.data();
		const choices = this.choices.data();
		if (!claim || !choices?.manager) return false;
		return choices.superAdmin || ![claim.staffUserId, claim.createdBy].includes(choices.userId);
	});
	readonly canDecide = computed(() => this.mayDecide() && this.claim.data()?.status === 'waiting');
	readonly canPayNow = computed(() => this.mayDecide() && this.waitsForPay());
	/** How it is, or was, paid back: what the card on the right explains. */
	readonly how = computed<ClaimPayBack>(() => this.claim.data()?.payBack ?? this.payBack());
	readonly ready = computed(() => {
		if (this.payBack() === 'petty') return !!this.boxId();
		if (this.payBack() === 'bank') return !!this.bankId();
		return !this.waitsForPay();
	});

	/** How cash above the day's limit on cash to one person was answered; nothing for a claim within it. */
	overLimitText({ cashOverLimit }: Pick<ExpenseClaim, 'cashOverLimit'>): string {
		if (!cashOverLimit) return '';
		const answer = cashOverLimit.exception?.name ?? this.transloco.translate('cash_not_deductible');
		return this.transloco.translate('cash_over_limit_kept', { answer });
	}

	async approve(): Promise<void> {
		const claim = this.claim.data();
		if (!claim) return;
		const write = {
			decision: 'approve' as const,
			payBack: this.payBack(),
			payBoxId: this.payBack() === 'petty' ? this.boxId() : null,
			bankLedgerId: this.payBack() === 'bank' ? this.bankId() : null,
			version: claim.version,
		};
		await this.decide(
			askingOverLimit(this.modals, (cashOverLimit) =>
				firstValueFrom(this.gateway.decide(claim.id, { ...write, cashOverLimit })),
			),
		);
	}

	/** Reject opens the reason card below the details: it comes into view with the cursor in the reason (ib-off). */
	toggleReject(): void {
		this.rejecting.update((open) => !open);
		revealOpened(document, 'claim_reason');
	}

	async reject(): Promise<void> {
		const claim = this.claim.data();
		if (!claim || !this.reason().trim()) return;
		await this.decide(() =>
			firstValueFrom(
				this.gateway.decide(claim.id, {
					decision: 'reject',
					reason: this.reason().trim(),
					version: claim.version,
				}),
			),
		);
	}

	private async decide(step: () => Promise<unknown>): Promise<void> {
		this.busy.set(true);
		try {
			await step();
			this.rejecting.set(false);
			this.notifier.showSuccess(this.transloco.translate('cash_claim_decided'));
			await this.queryClient.invalidateQueries({ queryKey: CASH_KEYS.all });
		} catch (error) {
			const problem = cashProblem(error, this.transloco);
			this.notifier.showError(this.transloco.translate(problem.key, problem.params));
		} finally {
			this.busy.set(false);
		}
	}
}
