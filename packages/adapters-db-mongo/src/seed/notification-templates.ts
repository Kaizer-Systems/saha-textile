import type { NotificationTemplate } from '@saha-textile/contracts';

/**
 * Transactional email templates the catalogue and the newsletter send: first-run setup adds them when missing (by message
 * and channel). The other messages' rows come from migration 0031 (`message-templates-per-channel.ts`), which runs after
 * the database-indexes step has made rows unique on message and channel. Each names the MSG91 email template it is sent as in
 * `emailTemplateId`: `saha_textile_email_<key>` (owner, 22 Dec 2026), the name the template is registered under at MSG91. The
 * sender passes the words and every link whole, built from its own shop address (`product_url`), so an email sent from
 * staging opens staging (owner, 23 Dec 2026: "Code sends the link").
 */
export const CATALOG_NOTIFICATION_TEMPLATES: readonly NotificationTemplate[] = [
	{
		id: 'tpl_back_in_stock',
		key: 'back_in_stock',
		channel: 'email',
		category: 'transactional',
		name: 'Back in stock',
		description: 'Variables: productSlug, productName, variantSku.',
		dltHeaderId: null,
		dltTemplateId: null,
		msg91SmsTemplateId: null,
		whatsappTemplateId: null,
		emailTemplateId: 'saha_textile_email_back_in_stock',
		emailSubject: { en: '##productName## is back in stock', bn: '##productName## আবার স্টকে এসেছে' },
		emailBody: {
			en: 'Good news: ##productName## can be bought again.',
			bn: 'সুখবর: ##productName## আবার কেনা যাচ্ছে।',
		},
		status: 'approved',
	},
	{
		id: 'tpl_product_question_answered',
		key: 'product_question_answered',
		channel: 'email',
		category: 'transactional',
		name: 'Question answered',
		description: 'Variables: questionId, productSlug.',
		dltHeaderId: null,
		dltTemplateId: null,
		msg91SmsTemplateId: null,
		whatsappTemplateId: null,
		emailTemplateId: 'saha_textile_email_product_question_answered',
		emailSubject: { en: 'Your question has an answer', bn: 'আপনার প্রশ্নের উত্তর দেওয়া হয়েছে' },
		emailBody: {
			en: 'We have answered the question you asked about a product.',
			bn: 'একটি পণ্য নিয়ে আপনার করা প্রশ্নের উত্তর আমরা দিয়েছি।',
		},
		status: 'approved',
	},
	{
		// The newsletter's "confirm your email" for guests (consent brief, approved 23 Dec 2026), as migrations 0033 and 0034
		// leave it: its MSG91 template waits for approval until staff mark it approved in Settings › Notifications.
		id: 'tpl_newsletter_confirm_email',
		key: 'newsletter_confirm',
		channel: 'email',
		category: 'transactional',
		name: 'Newsletter: confirm your email',
		dltHeaderId: null,
		dltTemplateId: null,
		msg91SmsTemplateId: null,
		whatsappTemplateId: null,
		emailTemplateId: 'saha_textile_email_newsletter_confirm',
		status: 'pending_approval',
	},
];
