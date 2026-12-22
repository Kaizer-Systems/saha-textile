import { HttpClient } from '@angular/common/http';
import { Injectable, NgZone, inject } from '@angular/core';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Observable, Subject } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { INotificationModel } from '@data-access/interfaces/notification.interface';
import { AdminToastFix, AdminToastPayload } from '@shared/ui/toast/admin-toast';

import { environment } from '../../../../public/environments/environment';

/** What a toast may say besides its message: a title line, the fix as a link, and who can do it (N4, N6). */
export interface ToastExtras {
	title?: string;
	fix?: AdminToastFix;
	who?: string;
}

@Injectable({
	providedIn: 'root',
})
export class NotificationService {
	private zone = inject(NgZone);
	private http = inject(HttpClient);
	private modalService = inject(NgbModal);
	private toastr = inject(ToastrService);

	public alertSubject = new Subject();

	public notification: boolean = true;

	/**
	 * A toast with nothing in it is worse than no toast.
	 *
	 * ngx-toastr happily builds its container for an empty string, so a blank message rendered as
	 * an empty outlined box — and several failing requests produced several of them. Refusing here
	 * means a caller that has genuinely nothing to say stays quiet, and the box only ever appears
	 * around real words.
	 */
	private hasSomethingToSay(message: string): boolean {
		return typeof message === 'string' && message.trim().length > 0;
	}

	showSuccess(message: string, extras?: ToastExtras): void {
		this.alertSubject.next({ type: 'success', message: message });
		this.zone.run(() => {
			this.modalService.dismissAll();
			if (this.notification && this.hasSomethingToSay(message)) {
				if (extras) this.toastr.success(message, extras.title, this.withExtras(extras));
				else this.toastr.success(message);
			}
		});
	}

	showError(message: string, extras?: ToastExtras): void {
		this.alertSubject.next({ type: 'error', message: message });
		this.zone.run(() => {
			if (this.notification && this.hasSomethingToSay(message)) {
				if (extras) this.toastr.error(message, extras.title, this.withExtras(extras));
				else this.toastr.error(message);
			}
		});
	}

	/**
	 * The amber toast (brief "Refunds, fees and draft entries" B7-RF3): something went only part of the way, such as a
	 * cancel whose refund the gateway refused. With a fix link it stays until its × or the link is used (AdminToast).
	 */
	showWarning(message: string, extras?: ToastExtras): void {
		this.alertSubject.next({ type: 'warning', message: message });
		this.zone.run(() => {
			if (this.notification && this.hasSomethingToSay(message)) {
				if (extras) this.toastr.warning(message, extras.title, this.withExtras(extras));
				else this.toastr.warning(message);
			}
		});
	}

	/** The fix link and the "who can do it" line travel to the toast as its payload (AdminToast). */
	private withExtras(extras: ToastExtras): { payload: AdminToastPayload } {
		return { payload: { fix: extras.fix, who: extras.who } };
	}

	getNotifications(payload?: Params): Observable<INotificationModel> {
		return this.http.get<INotificationModel>(`${environment.URL}/notification.json`, {
			params: payload,
		});
	}
}
