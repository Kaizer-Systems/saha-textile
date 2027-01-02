import { Component, inject } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, Select2OptionDirective } from 'ng-select2-component';

import { CounterDesk } from './counter-desk';

/**
 * The "Sold at the counter" switch on top of Create order (accounts brief P1; Order to Invoice brief, picture 12 as
 * redrawn on 22 Dec): shown only to a person with a day-sheet box at a store in their reach. On, Create order keeps
 * its own screen and fills it with what the counter needs (`CounterDesk`); this card then says the shop you are in and
 * whether its cash sheet is open, with the store picker when the header chip is on all locations and there are several.
 */
@Component({
	selector: 'app-counter-sale',
	templateUrl: './counter-sale.html',
	imports: [TranslocoModule, Select2, Select2OptionDirective],
})
export class CounterSale {
	readonly desk = inject(CounterDesk);
}
