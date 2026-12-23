import { Component, computed, effect, inject, input, output } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';

import { RupeesPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';

import { type GiveBackWay, OrderGiveBack } from './order-give-back';
import { heldMoneyRights } from './order-money-rights';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/**
 * Opens "Give back ₹…" on a way; true once the money has gone back. While the request is on its way the pop-up stays
 * (Esc and a click outside wait for the answer). However it closes, the caller reads the order again (OA-05).
 */
export async function openGiveBack(modals: NgbModal, detail: AdminOrderDetail, way: GiveBackWay): Promise<boolean> {
	const popup = modals.open(OrderGiveBack, {
		centered: true,
		size: 'lg',
		windowClass: 'theme-modal',
		ariaLabelledBy: 'gb_title',
		beforeDismiss: () => !(popup.componentInstance as OrderGiveBack).saving(),
	});
	void (popup.componentInstance as OrderGiveBack).start(detail, way);
	return !!(await popup.result.catch(() => null));
}

/**
 * "Held: ₹2,100" (Order to Invoice brief, picture 3): money paid for pieces a stock-out note left out, still the buyer's,
 * waiting on the order page (and on their customer page and the Worklist) until someone gives it back the way they
 * chose, or uses it on another item. Giving back needs See orders and Give money back, as the give-back route asks.
 */
@Component({
	selector: 'app-order-money-held',
	imports: [ActsAtDirective, TranslocoModule, RupeesPipe],
	templateUrl: './order-money-held.html',
})
export class OrderMoneyHeld {
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);

	readonly detail = input.required<AdminOrderDetail>();
	/**
	 * What the person may do with the money, by the rule the invoice pop-up uses too: give it back (See orders and
	 * Give money back, as the give-back route asks); the wallet and another item only for a buyer with an account (OA-08);
	 * another item also needs Order › Create (round 4 Q1, approved 23 Dec 2026).
	 */
	readonly rights = computed(() => heldMoneyRights(this.auth.permissions(), this.detail().order));
	/** The words above the buttons: by what the person may do, and whose page the money also waits on. */
	readonly bodyKey = computed(() => {
		const rights = this.rights();
		if (!rights.giveBack) return 'mh_body_look';
		if (!rights.account) return 'mh_body_guest';
		return this.detail().order.buyer?.kind === 'business' ? 'mh_body_business' : 'mh_body';
	});
	/** The Give back pop-up closed: true when money went back. The page reads the order again either way. */
	readonly changed = output<boolean>();

	/** Unsettled money left; a cancelled order's money goes back with its cancel, so none is held there. */
	readonly held = computed(() => {
		const order = this.detail().order;
		const left = order.moneyLeft;
		return left && order.status !== 'cancelled' && !left.settledAt && left.amountINR > 0 ? left : null;
	});
	readonly name = computed(() => {
		const order = this.detail().order;
		return order.buyer?.name ?? order.addresses?.delivery?.fullName ?? '';
	});
	readonly first = computed(() => this.name().split(' ')[0] as string);

	/**
	 * Round 4 (picture 32): the Worklist's eye and the customer page's order link open the order with `show=held`; the
	 * page then scrolls to this card once it shows.
	 */
	private readonly route = inject(ActivatedRoute);
	private scrolled = false;

	constructor() {
		effect(() => {
			if (this.scrolled || !this.held() || this.route.snapshot.queryParamMap.get('show') !== 'held') return;
			this.scrolled = true;
			setTimeout(() =>
				document.getElementById('money_held')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
			);
		});
	}

	async giveBack(way: GiveBackWay): Promise<void> {
		this.changed.emit(await openGiveBack(this.modals, this.detail(), way));
	}

	/** Picture 4: Create order for the same buyer, with the held money counted. */
	useForAnother(): void {
		void this.router.navigate(['/order/create'], { queryParams: { heldFrom: this.detail().order.id } });
	}
}
