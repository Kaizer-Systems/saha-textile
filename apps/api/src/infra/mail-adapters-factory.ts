import { MongoMailboxTokenStore } from '@saha-textile/adapters-db-mongo';
import { GmailMailbox, GmailMailDrop } from '@saha-textile/adapters-mail-gmail';
import type { MailboxPort, MailboxTokenStore, MailDropPort } from '@saha-textile/core-domain';

import type { AppConfig } from '../config/app-config';
import type { SharedLimit } from './cluster/shared-limit';
import { UnavailableMailboxAdapter, UnavailableMailboxTokenStore } from './unavailable-mailbox.adapter';

/** Encrypted token storage with the configured key, or none at all. */
export function buildMailboxTokenStore(config: AppConfig): MailboxTokenStore {
	const key = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
	return config.mail.tokenKey
		? new MongoMailboxTokenStore(
				key(config.mail.tokenKey),
				config.mail.tokenKeyPrevious ? key(config.mail.tokenKeyPrevious) : undefined,
			)
		: new UnavailableMailboxTokenStore();
}

/**
 * The Gmail adapter when the Google client is configured; otherwise every call says "not set up". With the shared
 * limit (the API app), each mailbox's calls are paced across every API copy (A-07), so N copies never spend N times
 * the mailbox's Gmail allowance.
 */
export function buildMailboxPort(config: AppConfig, limit?: Pick<SharedLimit, 'take'>): MailboxPort {
	const { googleClientId, googleClientSecret, redirectUri, domain } = config.mail;
	return googleClientId && googleClientSecret && redirectUri
		? new GmailMailbox({
				clientId: googleClientId,
				clientSecret: googleClientSecret,
				redirectUri,
				domain,
				...(limit
					? { pace: (key: string, max: number, windowMs: number) => limit.take(key, max, windowMs) }
					: {}),
			})
		: new UnavailableMailboxAdapter();
}

/** The way into Gmail that needs no connected mailbox, for Contact Us messages; null without its key. */
export function buildMailDrop(config: AppConfig): MailDropPort | null {
	const { contactKey: key, contactAddress: address } = config.mail;
	return key && address ? new GmailMailDrop({ key, address }) : null;
}
