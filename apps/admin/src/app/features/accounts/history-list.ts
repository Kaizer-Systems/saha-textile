import { Component, input } from '@angular/core';

import type { HistoryStep } from './voucher-history';

/**
 * The History list the owner approved on the voucher page (B8-HIST, voucher-view.html #voucher_history), promoted so
 * every document page shows its history the same way (B9-HIST, owner 23 Dec 2026: "why not expand on that approved
 * format only?"): each step's icon, what happened, when and who, then one line per change and its reason. The same
 * markup the voucher page drew, moved here unchanged; each page keeps its own heading around it.
 */
@Component({
	selector: 'app-history-list',
	templateUrl: './history-list.html',
})
export class HistoryList {
	readonly steps = input.required<readonly HistoryStep[]>();
}
