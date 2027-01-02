/** A timed job in the shop's own words, for the Release Console's Schedules page (English, as the console is). */
export interface TimedJobWords {
	readonly title: string;
	readonly about: string;
	/** When it runs, for a job due at set times of its own instead of every so often. */
	readonly runs?: string;
}

/**
 * Every timed job, by the name its lease carries, in the order the page lists them. A job added to the API or the
 * worker gets its words here; `timed-jobs.test.ts` finds one without.
 */
export const TIMED_JOB_WORDS: Readonly<Record<string, TimedJobWords>> = {
	'paypal-disputes': {
		title: 'PayPal disputes',
		about: 'Reads new disputes from PayPal and makes a draft entry for each',
	},
	'gift-card-round': {
		title: 'Gift cards to send',
		about: 'Issues the cards of paid orders, sends the ones whose day has come, reminds people before a card ends, and ends the ones past their last day',
	},
	'shop-payment-round': {
		title: 'Shop payments left open',
		about: 'Asks CCAvenue and PayPal again about payments still waiting, and frees stock held for a payment that never came',
	},
	'payment-request-round': {
		title: 'Payment links past their date',
		about: 'Marks a payment link as expired at its time, after asking PayPal whether it was paid',
	},
	'file-import-last-steps': {
		title: 'The last step of a file brought in',
		about: 'Lets a file count once all of its rows are written and checked',
	},
	'file-import-forgotten': {
		title: 'Files never sent to the end',
		about: 'Gives up a file whose sending nobody went on with for a day',
	},
	'refund-reask-round': {
		title: 'Refunds waiting for the gateway',
		about: 'Asks CCAvenue again about refunds it has not answered, and saves each answer on its refund voucher',
	},
	'credit-reminder-round': {
		title: 'Payment reminders for invoices on credit',
		about: 'Emails the payment reminders of a tax invoice on credit once it was sent to its buyer: weekly, before the due day, on it and past it, while money is still due and the message is switched on',
	},
	'undo-send': {
		title: 'Emails waiting out Undo send',
		about: 'Sends the Inbox’s emails once their Undo time is over',
	},
	'account-message-round': {
		title: 'Sign-in codes and reset links left over',
		about: 'Sends the sign-in codes and password reset links whose server stopped between answering and sending; normally there are none',
	},
	'waiting-message-round': {
		title: 'Messages left over after a change',
		about: 'Sends the order messages, invitations and other messages whose server stopped between saving the change and sending; one that is no longer true is left out. Normally there are none',
	},
	'contact-messages': {
		title: 'Contact Us messages',
		about: 'Puts messages from the Contact Us form into the mailbox again when the first try did not go through',
	},
	'notification-plan-round': {
		title: 'Message limits',
		about: 'Starts each channel’s message count again when its day, week or month is over, and turns a channel off at its limit when it is set to',
	},
	'event-clock': {
		title: 'Sale events',
		about: 'Starts and ends launches and sales on time',
	},
	'event-message': {
		title: 'Sale and launch messages',
		about: 'Emails a published sale or launch to the people who agreed to offers, once each, and stops when the event is cancelled',
	},
	'held-offer-sms': {
		title: 'Offer SMS by each country’s hours',
		about: 'Sends each sale and launch SMS when the sending hours of its number’s country open (Settings › Offer SMS hours, in all of a country’s zones), at most as many a day as that country allows, unless the person turned SMS offers off or the event ended',
	},
	'payroll-drafts': {
		title: 'Payroll drafts',
		about: 'Drafts last month’s payslips once that month’s attendance is locked',
	},
	'recurring-entries': {
		title: 'Recurring entries',
		about: 'Makes the draft of each rent or repeating entry on its day',
	},
	'countries-not-offered-names': {
		title: 'Names of the countries we don’t offer',
		about: 'Brings the names and calling codes on Settings › Countries we don’t offer up to date with the shop’s country data',
	},
	'details-on-their-day': {
		title: 'Names that begin on a later day',
		about: 'Gives the ledgers of a location’s cash boxes the location’s new name once the day it holds from has come',
	},
	'voucher-reversals': {
		title: 'Planned reversals',
		about: 'Posts the opposite entry of each voucher with a “Reverse on” day once that day has come',
	},
	'payout-row-match': {
		title: 'Payout rows without a payment',
		about: 'Looks again for the payment of each payout row waiting in Suspense, and clears it once it is found',
	},
	'cash-suspense': {
		title: 'Cash in suspense',
		about: 'Moves extra cash nobody claimed to other income once its days are over',
	},
	'sandbox-nightly-reset': {
		title: 'Sandbox reset',
		about: 'Puts the sandbox’s demo data back as it was',
		runs: 'every day at 03:00',
	},
	'worker-insights-refresh': {
		title: 'Insights figures',
		about: 'Brings the Insights figures up to date with changed orders',
	},
	'worker-search-outbox': {
		title: 'Search changes',
		about: 'Works out the stock of sets whose pieces sold, and sends product changes that wait to the search',
	},
	'worker-attribute-changes': {
		title: 'Products of a changed attribute',
		about: 'Gives the products that offer a changed attribute its new names, colours and pictures',
	},
	'worker-page-go-live-waiting': {
		title: 'Page Builder pages waiting to go live',
		about: 'Puts a page live as soon as the pictures it waits for are ready',
	},
	'worker-safety-net': {
		title: 'Photos and jobs left behind',
		about: 'Queues photos and videos again when their job was lost, and puts back any schedule Redis lost',
	},
	'worker-file-imports': {
		title: 'Files brought in',
		about: 'Reads files that are brought in, batch by batch, writes their rows and checks them against the file',
	},
	'worker-fx-fetch-due': {
		title: 'Exchange rates',
		about: 'Fetches the day’s exchange rates at the time set in Settings',
	},
	'worker-stock-alerts': {
		title: 'Back-in-stock alerts',
		about: 'Tells buyers who asked when a product is back in stock',
	},
	'worker-reprocess-stale': {
		title: 'Photos at an old quality',
		about: 'Makes photos again after their sizes or quality were changed',
	},
	'worker-zip-sweep': {
		title: 'Old photo downloads',
		about: 'Deletes .zip downloads a day after they were ready',
	},
	'worker-insights-nightly': {
		title: 'Insights, the whole night’s figures',
		about: 'Works out the recent orders’ Insights figures again',
	},
	'worker-search-check': {
		title: 'Search index check',
		about: 'Compares the search with the products and repairs what differs',
	},
	'worker-balance-check': {
		title: 'Balances check',
		about: 'Compares stock, wallets, gift cards, bills and advances with their entries and names what differs',
	},
	'worker-media-gc': {
		title: 'Unused photo files',
		about: 'Clears the files of photos nothing uses',
	},
	'worker-trash-purge': {
		title: 'Trash older than 30 days',
		about: 'Deletes for good what has been in the Media page’s Trash for 30 days',
	},
	'worker-upload-sweep': {
		title: 'Unfinished uploads',
		about: 'Clears uploads that were never finished, after a day',
	},
	'worker-cut-sweep': {
		title: 'Old picture cuts',
		about: 'Deletes swatch cuts nothing uses',
	},
	'worker-kept-files-sweep': {
		title: 'Files kept for a while',
		about: 'Deletes the old files of a replaced photo after 7 days',
	},
	'worker-spaces-check': {
		title: 'Photo storage check',
		about: 'Compares the photo storage with the records, lists what is missing or unknown, and counts a Media folder again whose number of files or size is wrong',
	},
	'worker-page-builder-nightly': {
		title: 'Page Builder nightly clean-up',
		about: 'Checks live and scheduled pages again and keeps their History to its limits',
	},
	'worker-youtube-refresh': {
		title: 'YouTube videos',
		about: 'Reads the channel’s newest videos for the shop',
	},
	'worker-weekly-insight': {
		title: 'Weekly insight',
		about: 'Works out the week’s bestsellers and related products',
	},
	'worker-product-videos-check': {
		title: 'Product videos check',
		about: 'Finds product videos that were made private or deleted on YouTube',
	},
};
