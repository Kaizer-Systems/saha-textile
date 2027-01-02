import { expect, request, test } from '@playwright/test';

import { withDatabase } from '../database';
import { formKey } from '../form-key';
import { COPIES, adminOnEveryCopy, expectOnce, needTwoCopies, type CopyApi } from './copies';
import { NEEDS_SIMULATOR, SIMULATOR, run, simulator, simulatorState } from './selling';

/**
 * N-01 (NCOPY-DESIGN §3.4): a Contact Us message sent while both copies' rounds run every 5 s (JOB_SPEED=60) lands in
 * the Contact Us mailbox once. Since 0d298f1e8 an attempt claims its message, imports it under a Message-ID fixed by its
 * id and first looks for that Message-ID when an earlier attempt may have placed it; since 57ac5a1c9 the round is
 * leased. The gateway simulator's stand-in Gmail is the mailbox: like Gmail, it places a message every time it is asked,
 * so its count is how often the copies imported one.
 */

/** The stand-in Gmail signs in whichever mailbox its code names, on the test domain (`mailSettingsFor`). */
const ADDRESS = `contact-${run}@saha-textile.test`;
/** Where messages go while no mailbox is chosen (`CONTACT_MAIL_ADDRESS` of the same settings). */
const OWN_ADDRESS = 'wecare@saha-textile.test';
/** Longer than two rounds of both copies, so each finds the message while the first attempt still holds it. */
const SLOW_IMPORT_MS = 12_000;

interface Stored {
	_id: string;
	status: string;
	attempts: number;
	gmailMessageId: string | null;
}

/** Sends the Contact Us form to one copy as a visitor does: no cookies, so no session. */
async function send(copy: string, subject: string): Promise<void> {
	const visitor = await request.newContext({ ignoreHTTPSErrors: true });
	try {
		const answer = await visitor.post(`${copy}/storefront/contact-messages`, {
			headers: formKey(),
			data: {
				name: 'Race Visitor',
				email: `visitor-${run}@example.test`,
				subject,
				message: `Is the blue saree in stock? ${subject}`,
				elapsedMs: 5_000,
			},
		});
		expect(answer.status(), await answer.text()).toBe(202);
	} finally {
		await visitor.dispose();
	}
}

const stored = (subject: string) => withDatabase((db) => db.collection<Stored>('contactMessages').findOne({ subject }));

/** How often the mailbox was handed this message. */
const imports = async (id: string) =>
	(await simulatorState()).mail.filter((mail) => mail.mailbox === ADDRESS && mail.messageId.includes(id)).length;

const fault = (rule: Record<string, unknown>) =>
	simulator('POST', '/simulator/faults', { gateway: 'gmail', operation: 'importMessage', ...rule });

test.describe('Contact Us messages across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	let mailboxId = '';
	test.beforeAll(async () => {
		({ copies, dispose } = await adminOnEveryCopy());
		if (!SIMULATOR) return;
		const admin = copies[0] as CopyApi;
		const { url } = await admin.ok<{ url: string }>('POST', '/admin/mailboxes/connect');
		const state = new URL(url).searchParams.get('state') ?? '';
		// Google's answer comes back to the other copy, as a load balancer may send it.
		const back = new URLSearchParams({ code: ADDRESS, state });
		const landed = await (copies[1] as CopyApi).call('GET', `/admin/mailboxes/oauth/callback?${back}`, {
			maxRedirects: 0,
		});
		expect(landed.headers['location']).toContain(`connected=${encodeURIComponent(ADDRESS)}`);
		const { rows } = await admin.ok<{ rows: { mailbox: { id: string; address: string } }[] }>(
			'GET',
			'/admin/mailboxes',
		);
		mailboxId = rows.find(({ mailbox }) => mailbox.address === ADDRESS)?.mailbox.id ?? '';
		await admin.ok('PUT', '/admin/mailboxes/contact-target', { mailboxId });
	});
	test.afterAll(async () => {
		if (mailboxId) {
			await copies[0]?.call('PUT', '/admin/mailboxes/contact-target', { data: { mailboxId: null } });
			await copies[0]?.call('POST', `/admin/mailboxes/${mailboxId}/disconnect`);
		}
		await dispose();
	});

	test('one message is imported once while both copies run the round', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const subject = `Slow mailbox ${run}`;
		await fault({ delayMs: SLOW_IMPORT_MS });
		await send(COPIES[0] as string, subject);
		await expect.poll(async () => (await stored(subject))?.status).toBe('sending');
		const id = (await stored(subject))?._id ?? '';
		await expect
			.poll(async () => (await stored(subject))?.status, { timeout: 60_000, intervals: [1_000] })
			.toBe('delivered');
		// Another round on each copy must leave the delivered message alone.
		await new Promise((done) => setTimeout(done, 12_000));
		await expectOnce(() => imports(id), `import of ${id}`);
		expect(await stored(subject)).toMatchObject({ status: 'delivered', attempts: 1 });
	});

	test('a message Gmail took, but whose answer was lost, is found again by either copy, not imported twice', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const subject = `Lost answer ${run}`;
		await fault({ loseAnswer: true });
		await send(COPIES[1] as string, subject);
		await expect
			.poll(async () => (await stored(subject))?.status, { timeout: 60_000, intervals: [500] })
			.toBe('delivered');
		const message = await stored(subject);
		await new Promise((done) => setTimeout(done, 12_000));
		await expectOnce(() => imports(message?._id ?? ''), `import of ${message?._id}`);
		// The first attempt failed; the second found the message where the first had left it.
		expect(message?.attempts).toBe(2);
		const placed = (await simulatorState()).mail.find((mail) => mail.messageId.includes(message?._id ?? ''));
		expect(message?.gmailMessageId).toBe(placed?.id);
	});

	test('a message reaches the shop although no mailbox is chosen, once, by the add-only key', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		await (copies[0] as CopyApi).ok('PUT', '/admin/mailboxes/contact-target', { mailboxId: null });
		const subject = `No mailbox ${run}`;
		await send(COPIES[0] as string, subject);
		await expect
			.poll(async () => (await stored(subject))?.status, { timeout: 60_000, intervals: [500] })
			.toBe('delivered');
		const id = (await stored(subject))?._id ?? '';
		await new Promise((done) => setTimeout(done, 12_000));
		const placed = (await simulatorState()).mail.filter((mail) => mail.messageId.includes(id));
		expect(placed.map(({ mailbox }) => mailbox)).toEqual([OWN_ADDRESS]);
	});
});
