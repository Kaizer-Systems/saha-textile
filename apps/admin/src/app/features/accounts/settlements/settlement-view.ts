import { DOCUMENT } from '@angular/common';
import { Component, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { payoutDifference } from './payout-difference';

import type { Settlement } from '@saha-textile/contracts';

/**
 * One payout (accounts brief Q10): its money and every row with the order it paid; printed through the browser. C-13: a
 * payout imported by mistake is undone here, and one undone says when and why.
 */
@Component({
	selector: 'app-settlement-view',
	templateUrl: './settlement-view.html',
	imports: [TranslocoModule, HasPermissionDirective],
})
export class SettlementView {
	readonly modal = inject(NgbActiveModal);
	private readonly document = inject(DOCUMENT);
	private readonly gateway = inject(SettlementsGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);

	readonly settlement = signal<Settlement | null>(null);

	start(settlement: Settlement, print: boolean): void {
		this.settlement.set(settlement);
		// Printing waits for the rows to be drawn.
		if (print) setTimeout(() => this.print(), 0);
	}

	print(): void {
		(this.document.defaultView as Window).print();
	}

	/** C-13: closes with true once the payout is undone, so the list is read again. */
	async undo(settlement: Settlement): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_settlement_title',
			body: 'undo_settlement_body',
			params: { provider: settlement.provider, reference: settlement.payoutReference },
			act: (reason) => firstValueFrom(this.gateway.undo(settlement.id, reason)),
		});
		if (done) this.modal.close(true);
	}

	/** Revision 8 (E4): what the payout's payments should have brought, and how it differs. */
	readonly difference = payoutDifference;

	rupees(paise: number): string {
		return rupees(paise);
	}

	day(date: string): string {
		return shortDate(date);
	}
}
