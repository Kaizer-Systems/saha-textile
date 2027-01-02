import type { Page, Route } from '@playwright/test';

import { dayInWords, indianDay, pickDay, pickRange, shownRange, tamperRange } from './date-box';
import { ADMIN, expect, test } from './support';

/**
 * The admin Inbox, with Gmail answered by the test: Gmail cannot be reached from a test run, and
 * the API's own Gmail calls are covered by its unit tests. Everything the admin does on the page
 * (address, folding, reply, the collision check, the send request) runs for real. The answers carry
 * every field the API's contracts give them (`@saha-textile/contracts` mailbox.ts), defaults included,
 * because the page reads them as the API sends them.
 */

const now = Date.now();
const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
const message = (id: string, fields: Record<string, unknown>) => ({
	id,
	to: 'wecare@shop.test',
	cc: '',
	replyTo: '',
	subject: 'Blouse alteration',
	html: `<p>${id} body</p>`,
	quoteHtml: '',
	unread: false,
	text: `${id} body`,
	hasRemoteImages: false,
	attachments: [],
	messageId: `<${id}@mail.test>`,
	references: '',
	contactForm: null,
	sentBy: null,
	labelIds: ['INBOX'],
	starred: false,
	large: false,
	...fields,
});
const priya = 'Priya Banerjee <priya@example.test>';
const shop = 'Saha Textile <wecare@shop.test>';

const mailboxes = [
	{
		mailboxId: 'mbx-wecare',
		address: 'wecare@shop.test',
		status: 'connected',
		rights: ['read', 'send', 'organise', 'bin'],
		canSend: true,
		unread: 1,
		sendAs: [
			{
				address: 'wecare@shop.test',
				displayName: 'Saha Textile',
				signature: '<p>Saha Textile, Barasat</p>',
				isPrimary: true,
			},
		],
	},
];

function conversation(extra: ReturnType<typeof message>[] = []) {
	return {
		id: 't1',
		subject: 'Blouse alteration',
		unread: false,
		labelIds: ['INBOX'],
		messages: [
			message('m1', { from: priya, date: at(50) }),
			message('m2', { from: shop, date: at(40), sentBy: 'Riya' }),
			message('m3', {
				from: priya,
				date: at(2),
				html: '<p>Perfect, thank you so much!</p>',
				quoteHtml: '<blockquote>m2 body</blockquote>',
				text: 'Perfect, thank you so much!',
			}),
			...extra,
		],
	};
}

const row = {
	id: 't1',
	from: priya,
	subject: 'Blouse alteration',
	snippet: 'Perfect, thank you so much!',
	to: 'wecare@shop.test',
	date: at(2),
	unread: false,
	messageCount: 3,
	participants: ['Priya Banerjee', 'Saha Textile'],
	fromContactForm: false,
	lastReplyBy: 'Riya',
	labelIds: ['INBOX'],
	unreadCount: 0,
	starred: false,
	important: false,
};

/** Answers the Inbox API. Set `state.arrived` to add a colleague's reply to the conversation from then on. */
async function gmail(page: Page) {
	const sent: unknown[] = [];
	const state = { arrived: false, slowSent: false };
	const saved = () => ({ draftId: 'd1', version: `v${Date.now()}`, savedAt: new Date().toISOString() });
	await page.route(/\/admin\/inbox(\/|\?|$)/, async (route: Route) => {
		const url = new URL(route.request().url());
		const path = url.pathname.replace(/^.*\/admin\/inbox/, '');
		const method = route.request().method();
		if (path === '' || path === '/') return route.fulfill({ json: mailboxes });
		if (path === '/all/threads') {
			const threads = [{ ...row, mailboxId: 'mbx-wecare', mailboxAddress: 'wecare@shop.test' }];
			return route.fulfill({ json: { threads, skipped: [] } });
		}
		if (path.endsWith('/threads')) {
			// A slow folder shows what the page does while Gmail answers (redesign R5).
			if (state.slowSent && url.searchParams.get('folder') === 'sent')
				await new Promise((done) => setTimeout(done, 1_500));
			return route.fulfill({ json: { threads: [row], nextPageToken: null, estimate: 1 } });
		}
		if (path.endsWith('/threads/t1')) {
			const late = state.arrived
				? [message('m4', { from: shop, date: at(0.03), sentBy: 'Arup', html: '<p>See you Saturday</p>' })]
				: [];
			return route.fulfill({ json: conversation(late) });
		}
		if (path.endsWith('/modify') || path.endsWith('/messages/read')) return route.fulfill({ json: { ok: true } });
		if (path.endsWith('/labels')) return route.fulfill({ json: [] });
		if (path.endsWith('/saved-replies')) {
			return route.fulfill({ json: { shared: [], personal: [], canEditShared: false } });
		}
		if (path.endsWith('/drafts') && method === 'GET') {
			return route.fulfill({ json: { drafts: [], nextPageToken: null } });
		}
		// Autosave: the reply is kept as a Gmail draft while it is written (C2).
		if (/\/drafts(\/d1)?$/.test(path)) return route.fulfill({ json: saved() });
		if (path.endsWith('/send')) {
			sent.push(route.request().postDataJSON());
			return route.fulfill({
				json: { outboxId: 'o1', draftId: 'd1', sendAt: new Date(Date.now() + 10_000).toISOString() },
			});
		}
		if (path.endsWith('/outbox/o1')) {
			return route.fulfill({
				json: { outboxId: 'o1', status: 'sent', draftId: 'd1', threadId: 't1', sentMessageId: 's1' },
			});
		}
		return route.fulfill({ status: 404, json: {} });
	});
	return { sent, state };
}

/** The reply's words, typed into the compose box's editor. */
const replyBody = (page: Page) => page.locator('#inbox_body [contenteditable="true"]');

test.describe('the admin Inbox', () => {
	test('lists conversations by who is in them and opens one at its own address', async ({ page }) => {
		await gmail(page);
		await page.goto(`${ADMIN}/inbox`);
		await expect(page).toHaveURL(/\/inbox\/wecare\/inbox$/);
		const listRow = page.locator('.inbox-list li a').first();
		await expect(listRow).toContainText('Priya Banerjee, Saha Textile');
		await expect(listRow).toContainText('Last reply by Riya');

		await listRow.click();
		await expect(page).toHaveURL(/\/inbox\/wecare\/inbox\/t1$/);
		await expect(page.locator('#inbox_subject')).toHaveText('Blouse alteration');
		// Older read messages fold to one line; the newest stays open with its quote folded.
		await expect(page.locator('#inbox_open_all')).toBeVisible();
		await expect(page.locator('iframe.inbox-frame')).toHaveCount(1);
		await page.locator('#inbox_open_all').click();
		await expect(page.locator('iframe.inbox-frame')).toHaveCount(3);
		await expect(page.getByText('Sent from the admin by Riya')).toBeVisible();

		// Back closes the conversation instead of leaving the Inbox.
		await page.goBack();
		await expect(page).toHaveURL(/\/inbox\/wecare\/inbox$/);
	});

	test('replies under the conversation, checks addresses, and quotes the answered message', async ({ page }) => {
		const { sent } = await gmail(page);
		await page.goto(`${ADMIN}/inbox/wecare/inbox/t1`);
		await page.locator('#inbox_reply_btn').click();
		await expect(page).toHaveURL(/draft=reply/);
		await expect(page.locator('#inbox_to')).toHaveValue('priya@example.test');
		await expect(page.getByText("Priya Banerjee's message is quoted below")).toBeVisible();

		await page.locator('#inbox_to').fill('priya@example.test, priya@example');
		await expect(page.locator('#inbox_to_problem')).toContainText('priya@example');
		await page.locator('#inbox_to').fill('priya@example.test');
		await replyBody(page).fill('Your blouse is ready for pickup.');
		await page.locator('#inbox_send_btn').click();

		await expect.poll(() => sent.length).toBe(1);
		expect(sent[0]).toMatchObject({
			from: 'wecare@shop.test',
			to: ['priya@example.test'],
			threadId: 't1',
			inReplyTo: '<m3@mail.test>',
			quoteMessageId: 'm3',
			body: 'Your blouse is ready for pickup.',
		});
		await expect(page).not.toHaveURL(/draft=/);
	});

	test('stops a reply when a colleague answered meanwhile, then sends on request', async ({ page }) => {
		const { sent, state } = await gmail(page);
		await page.goto(`${ADMIN}/inbox/wecare/inbox/t1`);
		await page.locator('#inbox_reply_btn').click();
		await replyBody(page).fill('We have kept it for you.');
		// Arup answers from another computer while this reply is being written.
		state.arrived = true;
		await page.locator('#inbox_send_btn').click();
		await expect(page.getByRole('alert').filter({ hasText: 'Arup has replied' })).toBeVisible();
		expect(sent).toHaveLength(0);
		await page.getByRole('button', { name: 'Send anyway' }).click();
		await expect.poll(() => sent.length).toBe(1);
	});

	test('one title row, folders that collapse and open by pointing, and a list that never moves (redesign, 24 Nov)', async ({
		page,
	}) => {
		const { state } = await gmail(page);
		await page.setViewportSize({ width: 1280, height: 860 });
		await page.goto(`${ADMIN}/inbox/wecare/inbox`);
		const firstRow = page.locator('.inbox-list li').first();
		await expect(firstRow).toBeVisible();

		// R1: the mailbox switcher sits in the title row and says what this mailbox allows.
		await page.locator('#inbox_mailbox').click();
		await expect(page.locator('.inbox-switch-menu')).toContainText('wecare@shop.test');
		await expect(page.locator('.inbox-switch-menu')).toContainText('Read and send');
		await page.keyboard.press('Escape');

		// R2: below 1400 px the folders start as icons; the toggle pins them open and the choice stays.
		const rail = page.locator('.inbox-rail-slot .inbox-rail');
		await expect(rail).toHaveClass(/is-icons/);
		await page.mouse.move(900, 500);
		await rail.hover();
		await expect(rail).toHaveClass(/is-peek/);
		await page.mouse.move(900, 500);
		await expect(rail).not.toHaveClass(/is-peek/);
		await page.locator('#inbox_rail_toggle').click();
		await expect(rail).not.toHaveClass(/is-icons/);
		await page.reload();
		await expect(page.locator('.inbox-rail-slot .inbox-rail')).not.toHaveClass(/is-icons/);

		// R4: ticking rows swaps the toolbar in place; nothing under it moves. Measured on the page, not in the window: the
		// page is a few pixels taller than this window, and a click may scroll it.
		const top = () => firstRow.evaluate((row) => row.getBoundingClientRect().top + scrollY);
		const before = await top();
		await page.locator('label[for="inbox_select_all"]').click();
		await expect(page.locator('#inbox_clear_selection')).toBeVisible();
		await expect(page.locator('#inbox_status')).toContainText('1 selected');
		expect(await top()).toBe(before);
		expect((await page.locator('#inbox_toolbar').boundingBox())?.height).toBe(40);
		await page.locator('#inbox_clear_selection').click();

		// R5: changing folder never covers the page; the rows fade under a progress line meanwhile.
		state.slowSent = true;
		await page.locator('.inbox-rail-slot a[href$="/sent"]').click();
		await expect(page.locator('.inbox-progress .progress')).toBeVisible();
		await expect(page.locator('app-loader')).toHaveCount(0);
		await expect(page.locator('.inbox-progress .progress')).toHaveCount(0);
		await expect(page).toHaveURL(/\/inbox\/wecare\/sent$/);

		// R3: the search options become Gmail's own words.
		await page.locator('#inbox_search_options').click();
		await page.locator('#inbox_search_from').fill('priya');
		await page.locator('label[for="inbox_search_attachment"]').click();
		// The calendar lies on the page itself; a day picked in it leaves the options open, with what they say.
		const day = page.locator('#inbox_search_date');
		await pickDay(page, day, indianDay(-1));
		await expect(day).toHaveValue(new RegExp(dayInWords(indianDay(-1)).slice('Fri, '.length)));
		await expect(page.locator('#inbox_search_from')).toHaveValue('priya');
		await page.locator('#inbox_search_go').click();
		await expect(page).toHaveURL(/q=from(:|%3A)priya(%20|\+)after(:|%3A)\S+(%20|\+)has(:|%3A)attachment/);
		await expect(page.locator('#inbox_status')).toContainText('Results for');
	});

	test('an automatic reply is on for the two days picked, whatever the page is made to say', async ({ page }) => {
		await gmail(page);
		const rights = [...(mailboxes[0]?.rights ?? []), 'settings'];
		await page.route(/\/admin\/inbox(\?|$)/, (route) =>
			route.fulfill({ json: mailboxes.map((mailbox) => ({ ...mailbox, rights })) }),
		);
		const reply = {
			enabled: false,
			subject: 'We are closed for the Pujas',
			message: 'We answer when we are back.',
			contactsOnly: false,
			domainOnly: false,
			startTime: null,
			endTime: null,
		};
		const signature = { address: 'wecare@shop.test', html: '', editable: true };
		const sent: (typeof reply & { asRead?: typeof reply })[] = [];
		await page.route(/\/admin\/inbox\/mbx-wecare\/settings/, (route) => {
			if (route.request().method() !== 'PUT')
				return route.fulfill({ json: { filters: [], vacation: reply, signature } });
			const { asRead, ...saved } = route.request().postDataJSON() as (typeof sent)[number];
			sent.push({ ...saved, asRead });
			return route.fulfill({ json: saved });
		});
		await page.goto(`${ADMIN}/inbox/wecare/settings`);
		await page.locator('#inbox_settings_tab_vacation').click();
		await page.locator('.switch', { has: page.locator('#inbox_vacation_on') }).click();
		const box = page.locator('#inbox_vacation_days');
		await pickRange(page, box, indianDay(2), indianDay(9));
		// The box made to say other days: the reply keeps the two picked. A reply may start on a day gone by, so none is shut.
		await tamperRange(page, box, null, shownRange(indianDay(700), indianDay(900)));
		await page.locator('#inbox_vacation_save').click();
		await expect.poll(() => sent.length).toBe(1);
		// From the first moment of the one in India to the last of the other, with the reply as the page read it: the API
		// refuses a save over what somebody else changed since.
		expect(sent[0]).toEqual({
			...reply,
			enabled: true,
			startTime: `${indianDay(1)}T18:30:00.000Z`,
			endTime: `${indianDay(9)}T18:30:00.000Z`,
			asRead: reply,
		});
	});

	test('on a phone the folders open in a drawer and the search sits under the title row (R8)', async ({ page }) => {
		await gmail(page);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`${ADMIN}/inbox/wecare/inbox`);
		await expect(page.locator('.inbox-list li').first()).toBeVisible();
		await page.locator('#inbox_folders_btn').click();
		const drawer = page.locator('.inbox-drawer');
		await expect(drawer).toBeVisible();
		await drawer.locator('a[href$="/sent"]').click();
		await expect(page).toHaveURL(/\/inbox\/wecare\/sent$/);
		await expect(drawer).toHaveCount(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	});
});
