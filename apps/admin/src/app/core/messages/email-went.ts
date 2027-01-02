import type { TranslocoService } from '@jsverse/transloco';
import type { MessageWent } from '@saha-textile/contracts';

import type { NotificationService } from '@data-access/services/notification.service';

/** The admin's words for a message that is on its way, and for one the provider refused. */
export const WENT_WORDS = { waiting: 'cofr_state_waiting', failed: 'ord_request_failed' } as const;

/** "Email: Waiting" while it is on its way or tried again by itself, "Email: Failed" once the provider refused it. */
export const emailWords = (transloco: Pick<TranslocoService, 'translate'>, went: keyof typeof WENT_WORDS): string =>
	`${transloco.translate('email')}: ${transloco.translate(WENT_WORDS[went])}`;

/**
 * What became of an invitation's email. The invitation is saved and waits on the Users list either way, where its envelope sends
 * the email again. `sent` is the page's own sentence for one that went.
 */
export function sayInvited(
	notifier: Pick<NotificationService, 'showSuccess' | 'showError'>,
	transloco: Pick<TranslocoService, 'translate'>,
	{ email, went, sent }: { email: string; went: MessageWent; sent: string },
): void {
	if (went === 'sent') notifier.showSuccess(sent);
	else if (went === 'waiting') notifier.showSuccess(emailWords(transloco, went), { title: email });
	else notifier.showError(transloco.translate('email_not_sent'), { title: email });
}
