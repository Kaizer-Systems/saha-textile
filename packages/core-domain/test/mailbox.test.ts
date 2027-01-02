import { describe, expect, it } from 'vitest';

import { MailboxAccessRevoked, MailDropRefused } from '../src/ports/mailbox.port';
import {
	ACTION_RIGHT,
	contactMailId,
	contactSender,
	FOLDER_LABELS,
	isContactMailId,
	labelChange,
	legacyMailboxRights,
	mailboxRights,
	namesShopAddress,
	onDomain,
	replySubject,
	withNeededRights,
} from '../src/mailbox/mailbox-rules';

describe('mailbox rules', () => {
	const access = [
		{ mailboxId: 'm1', adminUserId: 'riya', rights: legacyMailboxRights(true) },
		{ mailboxId: 'm1', adminUserId: 'arup', rights: legacyMailboxRights(false) },
	];

	it('gives each admin user only the rights they were given, mailbox by mailbox', () => {
		expect([...mailboxRights(access, 'riya', 'm1')]).toEqual(['read', 'send', 'organise', 'bin']);
		expect([...mailboxRights(access, 'arup', 'm1')]).toEqual(['read']);
		expect(mailboxRights(access, 'arup', 'm2').size).toBe(0);
		expect(mailboxRights(access, 'owner', 'm1').size).toBe(0);
	});

	it('adds what each right needs, once, in a fixed order', () => {
		expect(withNeededRights(['delete_forever'])).toEqual(['read', 'bin', 'delete_forever']);
		expect(withNeededRights(['settings', 'send', 'send'])).toEqual(['read', 'send', 'settings']);
		expect(ACTION_RIGHT.trash).toBe('bin');
		expect(ACTION_RIGHT.archive).toBe('organise');
	});

	it('maps folders, actions and reply subjects', () => {
		expect(FOLDER_LABELS.all).toBeNull();
		expect(labelChange('mark_read')).toEqual({ add: [], remove: ['UNREAD'] });
		expect(labelChange('mark_unread')).toEqual({ add: ['UNREAD'], remove: [] });
		expect(labelChange('archive')).toEqual({ add: [], remove: ['INBOX'] });
		expect(labelChange('move_to_inbox')).toEqual({ add: ['INBOX'], remove: [] });
		expect(labelChange('spam')).toEqual({ add: ['SPAM'], remove: ['INBOX'] });
		expect(labelChange('not_spam')).toEqual({ add: ['INBOX'], remove: ['SPAM'] });
		expect(replySubject(' Blouse ')).toBe('Re: Blouse');
		expect(replySubject('RE: Blouse')).toBe('RE: Blouse');
	});

	it('keeps mailboxes on the shop domain', () => {
		expect(onDomain('wecare@SahaTextile.com', 'sahatextile.com')).toBe(true);
		expect(onDomain('someone@gmail.com', 'sahatextile.com')).toBe(false);
		expect(onDomain('broken', 'sahatextile.com')).toBe(false);
	});

	it('names a revoked mailbox', () => {
		expect(new MailboxAccessRevoked('wecare@shop.test')).toMatchObject({ name: 'MailboxAccessRevoked' });
	});

	it("names a refused key by the service's own word for it", () => {
		expect(new MailDropRefused('unauthorized_client')).toMatchObject({
			name: 'MailDropRefused',
			reason: 'unauthorized_client',
			message: 'The mail service refused the add-only key: unauthorized_client',
		});
	});

	it('gives each Contact Us message one fixed Message-ID, and knows both forms of it', () => {
		expect(contactMailId('contact_4b1d')).toBe('<contact_4b1d@sahatextile.com>');
		expect(isContactMailId(contactMailId('contact_4b1d'))).toBe(true);
		expect(isContactMailId(' contact_4b1d@sahatextile.com ')).toBe(true);
		expect(isContactMailId('<contact-0b6e@saha-textile.local>')).toBe(true);
		expect(isContactMailId('<contact_4b1d@example.test>')).toBe(false);
		expect(isContactMailId('<order-1@sahatextile.com>')).toBe(false);
	});

	it("knows an address of the shop's own domain however it is typed", () => {
		for (const own of [
			'wecare@sahatextile.com',
			'WeCare@SahaTextile.COM',
			'someone@mail.sahatextile.com',
			'Accounts <accounts@sahatextile.com>',
			'Accounts accounts @ sahatextile . com',
			'accounts＠ｓａｈａｔｅｘｔｉｌｅ.com',
			'accounts@\u200bsahatextile\u00ad.com',
			'rina@x.test wecare@sahatextile.com',
		])
			expect(namesShopAddress(own, 'SahaTextile.com'), own).toBe(true);
		for (const other of [
			'rina@gmail.com',
			'sahatextile.com',
			'Rina of sahatextile.com',
			'rina@notsahatextile.com',
			'sahatextile.com@gmail.com',
			'',
		])
			expect(namesShopAddress(other, 'sahatextile.com'), other).toBe(false);
	});

	it("never names one of the shop's own addresses as the sender of a Contact Us mail, and says what was typed", () => {
		const from = (name: string, email: string) => contactSender({ name, email }, 'sahatextile.com');
		expect(from('Rina Das', 'rina@x.test')).toEqual({
			fromName: 'Rina Das',
			fromAddress: 'rina@x.test',
			note: null,
		});
		expect(from('Accounts', 'accounts@Mail.SahaTextile.com')).toEqual({
			fromName: 'Contact Us form',
			fromAddress: 'contact-us-form@sahatextile.com',
			note: "Careful: the visitor typed an address of our own domain (accounts@Mail.SahaTextile.com). The form can't prove who wrote this.",
		});
		expect(from('wecare@sahatextile.com', 'rina@x.test')).toEqual({
			fromName: '',
			fromAddress: 'rina@x.test',
			note: "Careful: the visitor typed an address of our own domain (wecare@sahatextile.com). The form can't prove who wrote this.",
		});
	});
});
