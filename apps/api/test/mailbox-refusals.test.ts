import { HttpException } from '@nestjs/common';
import type { Mailbox, MailboxRight } from '@saha-textile/contracts';
import { MailboxAccessRevoked } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import {
	MailboxBookkeeping,
	attachmentsTooLarge,
	needsReconnect,
	rightMissing,
} from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';

/** What a refused mailbox step answers: its status, and the code and values the admin finds its words by. */

const care = { id: 'care', address: 'care@shop.test', status: 'connected' } as unknown as Mailbox;
const answered = (error: unknown) => {
	if (!(error instanceof HttpException)) throw error;
	const body = error.getResponse() as { message: string; issues: { code: string; params?: object }[] };
	return [error.getStatus(), body.message, body.issues.map((issue) => [issue.code, issue.params])];
};

describe('why a mailbox step is refused', () => {
	it('names the right the person needs', () => {
		const rights: MailboxRight[] = ['read', 'send', 'organise', 'bin', 'delete_forever', 'labels', 'settings'];
		for (const right of rights) {
			const code = `mailbox_right_missing_${right}`;
			expect(answered(rightMissing(right))).toEqual([403, code, [[code, undefined]]]);
		}
	});

	it('names the mailbox to connect again, and the size the files went over', () => {
		expect(answered(needsReconnect('care@shop.test'))).toEqual([
			409,
			'mailbox_needs_reconnect',
			[['mailbox_needs_reconnect', { address: 'care@shop.test' }]],
		]);
		expect(answered(attachmentsTooLarge(25 * 1024 * 1024))).toEqual([
			413,
			'attachments_too_large',
			[['attachments_too_large', { limitMB: 25 }]],
		]);
	});

	it('lets an Administrator go on, and tells anyone else that it takes a super admin', async () => {
		const none = {} as never;
		const mail = { mail: { tokenKey: null } } as never;
		const access = { isAdministrator: async (id: string | null | undefined) => id === 'adm_boss' };
		const admin = new MailboxesAdminService(
			none,
			none,
			none,
			none,
			none,
			none,
			none,
			none,
			none,
			mail,
			none,
			none,
			access,
		);
		await expect(admin.requireSuperAdmin('adm_boss')).resolves.toBeUndefined();
		const said = await admin.requireSuperAdmin('adm_1').catch((error: unknown) => answered(error).slice(0, 2));
		expect(said).toEqual([403, 'super_admin_only']);
	});

	it('tells a change Gmail refused from Gmail being busy or not answering', async () => {
		const books = new MailboxBookkeeping({ change: async (box: Mailbox) => box } as never);
		const refused = (error: unknown) =>
			books
				.guard(care, () => Promise.reject(error))
				.then(
					() => null,
					(answer: unknown) => answered(answer).slice(0, 2),
				);
		expect(await refused({ status: 409 })).toEqual([502, 'gmail_refused']);
		expect(await refused({ status: 429 })).toEqual([429, 'gmail_busy']);
		expect(await refused({ status: 503 })).toEqual([502, 'gmail_not_answering']);
		expect(await refused({ status: 302 })).toEqual([502, 'gmail_not_answering']);
		expect(await refused(new Error('no line'))).toEqual([502, 'gmail_not_answering']);
		expect(await refused(new MailboxAccessRevoked(care.address))).toEqual([409, 'mailbox_needs_reconnect']);
	});
});
