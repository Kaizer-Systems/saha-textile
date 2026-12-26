import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, TemplateRef, inject, viewChild } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { PageService } from '@data-access/services/page.service';

import { Button } from '../../button/button';

@Component({
	selector: 'app-delivery-return-modal',
	templateUrl: './delivery-return-modal.html',
	styleUrls: ['./delivery-return-modal.scss'],
	imports: [Button, TranslocoModule],
})
export class DeliveryReturnModal {
	private modalService = inject(NgbModal);
	private platformId = inject<Object>(PLATFORM_ID);
	private pages = inject(PageService);
	private locale = inject(ACTIVE_LOCALE);

	readonly DeliveryReturnModal = viewChild<TemplateRef<string>>('deliveryReturnModal');

	public closeResult: string;
	public modalOpen: boolean = false;
	public policy: string;

	/**
	 * Opens on the shop's own Refund and Returns page (Admin › Pages), in the page language, so the pop-up and the
	 * page say the same thing. A failed read shows the shop's usual notice and opens nothing.
	 */
	openReturns(): void {
		this.pages.getPage('refund-returns', this.locale).subscribe({
			next: (page) => void this.openModal(page.content),
			error: () => undefined,
		});
	}

	async openModal(value: string) {
		if (isPlatformBrowser(this.platformId)) {
			this.policy = value;
			this.modalOpen = true;
			this.modalService
				.open(this.DeliveryReturnModal(), {
					ariaLabelledBy: 'profile-Modal',
					centered: true,
					windowClass: 'theme-modal modal-lg',
				})
				.result.then(
					(result) => {
						`Result ${result}`;
					},
					(reason) => {
						this.closeResult = `Dismissed ${this.getDismissReason(reason)}`;
					},
				);
		}
	}

	private getDismissReason(reason: ModalDismissReasons): string {
		if (reason === ModalDismissReasons.ESC) {
			return 'by pressing ESC';
		} else if (reason === ModalDismissReasons.BACKDROP_CLICK) {
			return 'by clicking on a backdrop';
		} else {
			return `with: ${reason}`;
		}
	}
}
