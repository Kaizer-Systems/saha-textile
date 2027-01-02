import { Component, computed, inject } from '@angular/core';

import { bellLine, BellReads } from '@core/bell/bell-reads';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { injectNotificationsQuery } from '@data-access/queries/notification.queries';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import type { INotification } from '@data-access/interfaces/notification.interface';

@Component({
	selector: 'app-notification',
	templateUrl: './notification.html',
	styleUrls: ['./notification.scss'],
	imports: [PageWrapper, AdminDatePipe],
})
export class Notification {
	private readonly notificationsQuery = injectNotificationsQuery();
	readonly notifications = computed(() => this.notificationsQuery.data()?.data ?? []);
	private readonly reads = inject(BellReads);

	/** Read here or in the bell, which marks them all at once. */
	isUnread(notification: INotification): boolean {
		return !notification.read_at && !this.reads.isRead(bellLine.note(notification));
	}
}
