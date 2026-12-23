import { createHash, createHmac, hkdfSync } from 'node:crypto';

import type { PaymentRequest } from '@saha-textile/contracts';
import type { PaymentRequestRepository } from '@saha-textile/core-domain';

import type { AppConfig } from '../config/app-config';

/** The hash a payment link is stored and looked up under: of the token, never the token itself. */
export const hashPayToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Names the key the pay link tokens are made with, apart from every other use of the server's token key. */
const PAY_LINK_KEY_LABEL = 'saha-textile pay link token v1';
/** 24 bytes: 32 letters in the link, as a pay link has always had. */
const TOKEN_BYTES = 24;

type PayLinkConfig = Pick<AppConfig, 'cookies' | 'jwt' | 'media'>;
type Linked = Pick<PaymentRequest, 'id' | 'tokenHash'>;

/**
 * Our forwarding link `<shop>/pay/<token>` of a payment request, worked out, never stored.
 *
 * The token is a keyed hash of the request's own id, so the same request always gives the same link and the database
 * holds only the hash of the token (`tokenHash`), which opens nothing. Whoever reads the database, a backup or a
 * stored request cannot open a pay page: that needs the server's key as well.
 *
 * ## The key
 *
 * No secret of its own: the key is drawn from the server's token key (`CSRF_SECRET`, or `JWT_REFRESH_SECRET` when
 * that is unset; the same choice `TokenHasher` makes) by HKDF under a label of its own. The token key is the
 * material HKDF reads, not the key of the hash: the token key's other use (an HMAC of a value someone sent, stored
 * as a counter's or a token's key) can therefore never be made to give out a pay link token, whatever value is sent.
 *
 * ## A planned change of the token key
 *
 * For 30 days the previous key stays set. A link is looked up by the hash of its token, which no key takes part in,
 * so a link made before the change opens until it ends. To build a request's link again both keys are tried, and
 * the one whose token matches the stored hash is the request's: nothing records which key made it, because the hash
 * itself says. A request whose hash neither key gives (its key is gone, or its token was a random one from before
 * tokens were worked out) still opens with the link already sent, and cannot be built again; `payLinkToSend` gives
 * such a request a token of today's key the first time it is sent again.
 */
export class PayLinks {
	private readonly keys: readonly Buffer[];
	private readonly shopOrigin: string | null;

	constructor(config: PayLinkConfig) {
		const current = config.cookies.csrfSecret ?? config.jwt.refreshSecret;
		const previous = config.cookies.csrfSecret
			? config.cookies.csrfSecretPrevious
			: config.jwt.refreshSecretPrevious;
		const tokenKeys = previous && previous !== current ? [current, previous] : [current];
		this.keys = tokenKeys.map((key) =>
			Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), PAY_LINK_KEY_LABEL, 32)),
		);
		this.shopOrigin = config.media.shopOrigin?.replace(/\/$/, '') ?? null;
	}

	private tokens(requestId: string): string[] {
		return this.keys.map((key) =>
			createHmac('sha256', key).update(requestId).digest().subarray(0, TOKEN_BYTES).toString('base64url'),
		);
	}

	/** The token a request made now is given, under today's key. Its hash is what is stored. */
	token(requestId: string): string {
		return this.tokens(requestId)[0] as string;
	}

	/** The link a request made (or given a new token) now has; none when the deployment names no shop address. */
	fresh(requestId: string): string | null {
		return this.shopOrigin ? `${this.shopOrigin}/pay/${this.token(requestId)}` : null;
	}

	/**
	 * The request's link, built again from its id: the token of today's key or the previous one, whichever the stored
	 * hash belongs to. None when neither does (see the class note), or when the deployment names no shop address.
	 */
	linkOf(request: Linked): string | null {
		if (!this.shopOrigin) return null;
		const token = this.tokens(request.id).find((candidate) => hashPayToken(candidate) === request.tokenHash);
		return token ? `${this.shopOrigin}/pay/${token}` : null;
	}

	/** The request as an answer to its own staff or its own buyer carries it: with its link worked out. */
	withLink<T extends PaymentRequest>(request: T): T {
		return { ...request, ourUrl: this.linkOf(request) };
	}
}

/**
 * The link a message about this request carries, and the request as it is stored once that link works.
 *
 * A request whose link can be built again gives it, and nothing is written. One that cannot (see `PayLinks`) is
 * given the token of today's key first, by one guarded write on the hash it had: of two sends at the same moment,
 * on any number of API copies, one write changes the request and both carry the same link, because the token
 * depends only on the request's id and the key. The token it had stops opening the pay page in that same write, so
 * a link that was once stored in clear ends the first time the request is sent again.
 *
 * `link` is null when the deployment names no shop address, or when the request changed under this call in a way
 * that leaves no link to give (the caller then sends none, or refuses).
 */
export async function payLinkToSend(
	links: PayLinks,
	requests: Pick<PaymentRequestRepository, 'findById' | 'rekeyToken'>,
	request: PaymentRequest,
): Promise<{ request: PaymentRequest; link: string | null }> {
	const known = links.linkOf(request);
	if (known) return { request, link: known };
	const fresh = links.fresh(request.id);
	if (!fresh) return { request, link: null };
	await requests.rekeyToken(request.id, request.tokenHash, hashPayToken(links.token(request.id)));
	// Read again whoever won: the stored hash decides, never what this call meant to write.
	const stored = (await requests.findById(request.id)) ?? request;
	return { request: stored, link: links.linkOf(stored) };
}
