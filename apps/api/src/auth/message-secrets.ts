import { createHmac } from 'node:crypto';

import { purposeKeys } from '../common/sealing';
import type { AppConfig } from '../config/app-config';

type KeyConfig = Pick<AppConfig, 'cookies' | 'jwt'>;

/** The keys of the messages still to send: one seals the address, the other makes the code or link. */
export const messageKeys = (config: KeyConfig, use: 'address sealing' | 'codes and links'): readonly Buffer[] =>
	purposeKeys(config, 'saha-textile-account-message', use);

/**
 * What a message carries, made from its id with a key only the server holds: the same whenever and wherever it is
 * made, so a copy that takes a message over sends the very code or link the first one wrote down, and neither is
 * stored anywhere. Today's secret first; then, for the 30 days after a planned key change, the one made with the key
 * before it, for a link that was sent with that one.
 */
export const messageSecrets = (config: KeyConfig, messageId: string): readonly [string, ...string[]] =>
	messageKeys(config, 'codes and links').map((key) => createHmac('sha256', key).update(messageId).digest('hex')) as [
		string,
		...string[],
	];
