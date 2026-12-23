import type { NotificationStop, StockAlertRun } from '@saha-textile/core-domain';

/** Why back-in-stock emails cannot go, as the worker's log and the job's run record say it (English, as the console is). */
export const STOCK_ALERT_STOP_WORDS: Readonly<Record<NotificationStop, string>> = {
	suppressed_channel_disabled: 'transactional email is switched off in Settings › Notifications',
	suppressed_use_disabled: 'Back in stock is switched off for email in Settings › Communications',
	suppressed_plan_limit: 'the email plan’s limit for this period is reached',
	template_disabled: 'the Back in stock email template is set to disabled in Settings › Notifications',
	no_provider: 'this server has no email provider key, so nothing can be sent',
};

/**
 * One back-in-stock run in words: its counts, or why it was skipped (owner, 23 Dec 2026: a run while emails are off is
 * skipped without trying), so the run record on the Release Console's Schedules page shows it.
 */
export function stockAlertRunWords(run: StockAlertRun): string {
	const counts = `${run.sent} sent, ${run.held} held, ${run.waiting} waiting`;
	if (!run.skipped) return `Stock alerts: ${counts}`;
	const why = `back-in-stock emails are off: ${STOCK_ALERT_STOP_WORDS[run.skipped]}`;
	// Nothing counted means nothing was tried; else emails went off during the run, after those counts.
	return run.sent + run.held + run.waiting === 0
		? `Stock alerts skipped, ${why}`
		: `Stock alerts: ${counts}, then stopped, ${why}`;
}
