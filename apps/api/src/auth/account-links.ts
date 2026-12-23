import type { SessionAudience } from '@saha-textile/contracts';

import type { AppConfig } from '../config/app-config';

/** The pages an account email's button opens, each reading its token from `?token=`. */
export type AccountPage = '/auth/activate' | '/auth/update-password' | '/auth/verify-email' | '/auth/accept-invite';

/**
 * The whole link an account email's button opens: activation, password reset, email check and staff invitation (owner,
 * 23 Dec 2026: "Code sends the link"). It is built from this deployment's own shop or admin address, as the order links
 * are, so an email sent from staging opens staging and the flow can be tested there; a template that built the link
 * itself always opened the live shop. The token travels inside it, never stored or logged.
 *
 * Senders still send the token on its own as well, because the MSG91 template versions that build the link from it stay
 * active until the versions with the link variable are approved.
 *
 * An address that is not set (a computer without `SHOP_ORIGIN` or `ADMIN_ORIGIN`) leaves the path alone, as the order
 * links do; a server always has both, set by Compose.
 */
export function accountLink(config: AppConfig, audience: SessionAudience, page: AccountPage, token: string): string {
	const origin = audience === 'admin' ? config.media.adminOrigin : config.media.shopOrigin;
	return `${origin?.replace(/\/$/, '') ?? ''}${page}?token=${encodeURIComponent(token)}`;
}
