/**
 * Authentication rate-limit policy.
 *
 * Pure data and a pure decision. No clock, no storage, no framework — the counter store
 * lives behind `AuthRateLimitRepository`, and swapping Mongo for Redis must not touch a
 * single number here.
 *
 * ## Why the numbers look generous on IP and strict on identifier
 *
 * Indian consumer internet is overwhelmingly carrier-grade NAT: Jio and Airtel put
 * thousands of subscribers behind one public IPv4 address. A per-IP limit tight enough to
 * stop an attacker is tight enough to lock out a town, and the user experiences it as
 * "wrong password" on a password they typed correctly. So the identifier is the sharp
 * control — it is the thing actually under attack — and the address is a coarse abuse
 * signal with room to breathe.
 *
 * ## Why counting mode matters more than any ceiling
 *
 * Counting every ATTEMPT means a legitimate signed-in customer consumes the same budget as
 * someone guessing, and behind CGNAT the honest majority exhausts it first. Counting
 * FAILURES inverts that: an attacker's requests are all failures and are all counted, while
 * a successful login costs nothing. That is what makes a strict limit affordable.
 *
 * Actions that spend a real resource on success — sending an email, creating an account —
 * cannot use failure counting, because the cost is incurred whether or not the caller was
 * honest. Those count attempts, and lean on the identifier scope to stay fair.
 *
 * ## Codes are paid for, so three limits stand behind each other
 *
 * Anyone may ask for a sign-up code: the address has no account yet, so nothing about it can be
 * checked first. The address is limited (one phone is not messaged again and again), the caller is
 * limited (one network does not work through a list of numbers), and the shop as a whole is limited
 * (many networks together still have an end). None of the three is kept in the browser's cookie, so
 * a new cookie never gives a new budget.
 *
 * ## A device that has signed in before has a budget of its own
 *
 * One budget per operator, shared by everybody who types their name, would let a stranger use it up
 * and keep the operator out. So a browser that has signed in as that operator before (the server's own
 * mark in its cookie proves it) is counted apart, by the same numbers. A stranger's budget is exactly
 * what it was, and nothing a stranger does touches the other one.
 */

/**
 * Which key a limit is counted against. `shop` is one count for everybody together: the ceiling on
 * what the shop will spend, not a limit on any person.
 */
export type RateLimitScope = 'identifier' | 'ip' | 'shop';

/**
 * `failures` — only unsuccessful attempts count, and a success clears the identifier's
 * budget. For credential guessing, where success proves the caller was not attacking.
 *
 * `attempts` — every call counts, because the action spends something on success too.
 */
export type RateLimitCounting = 'failures' | 'attempts';

export interface RateLimitRule {
	/** Refuse once the count within the window EXCEEDS this. */
	max: number;
	windowSeconds: number;
}

export interface RateLimitActionPolicy {
	counting: RateLimitCounting;
	/** Absent means the action is not limited on that scope. */
	identifier?: RateLimitRule;
	ip?: RateLimitRule;
	shop?: RateLimitRule;
}

/**
 * Every rate-limited authentication action.
 *
 * Storefront and admin login are separate entries on purpose. They shared one bucket, so a
 * burst of customer traffic could exhaust the budget the back office depends on — a
 * customer-facing action locking out staff from the same office address.
 */
export type AuthRateLimitAction =
	| 'storefront_login'
	| 'storefront_register'
	| 'signup_code'
	| 'admin_login'
	| 'admin_known_device'
	| 'admin_pin_login'
	| 'admin_known_device_pin'
	| 'admin_known_device_pin_lock'
	| 'step_up'
	| 'refusal_record'
	| 'otp_request'
	| 'otp_verify'
	| 'password_reset'
	| 'product_question'
	| 'stock_alert'
	| 'catalog_search'
	| 'search_click'
	| 'cart_write'
	| 'wishlist_write'
	| 'consent_write'
	| 'contact_message'
	| 'share_open'
	| 'share_password'
	| 'offers_link'
	| 'newsletter_subscribe'
	| 'account_link';

const MINUTES = 60;
const HOURS = 60 * MINUTES;

/**
 * The tuning surface. Changing a ceiling is a one-line diff here, reviewed like any other
 * behaviour and covered by tests — deliberately not an environment variable, because these
 * numbers are policy rather than deployment topology and should not differ per environment.
 */
export const AUTH_RATE_LIMIT_POLICY: Readonly<Record<AuthRateLimitAction, RateLimitActionPolicy>> = {
	storefront_login: {
		counting: 'failures',
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
		ip: { max: 100, windowSeconds: 15 * MINUTES },
	},
	admin_login: {
		counting: 'failures',
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
		// Lower than the storefront: the back office has a handful of operators, so a
		// hundred failures from one address is noise the storefront might produce and the
		// admin never should.
		ip: { max: 50, windowSeconds: 15 * MINUTES },
	},
	/**
	 * Password tries by one browser that has signed in as this operator before, signing in, on the lock
	 * screen and wherever the current password is asked for. The same numbers as a stranger's.
	 */
	admin_known_device: {
		counting: 'failures',
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
	},
	/**
	 * The owner-locked control is five failed PIN attempts locking PIN use for fifteen
	 * minutes, and that is enforced per ACCOUNT through `pinLockedUntil` — not here. This
	 * IP ceiling exists only to make distributed guessing expensive, and it is deliberately
	 * high: the previous per-IP five would let any five failures anywhere behind a shared
	 * address lock PIN login for every operator on it.
	 */
	admin_pin_login: {
		counting: 'failures',
		ip: { max: 200, windowSeconds: 15 * MINUTES },
	},
	/** The same five for one browser that has signed in as this operator before; the fifth starts the lock below. */
	admin_known_device_pin: {
		counting: 'failures',
		identifier: { max: 5, windowSeconds: 15 * MINUTES },
	},
	/** PIN use locked in that browser: fifteen minutes from the fifth wrong try, as the shared lock is. */
	admin_known_device_pin_lock: {
		counting: 'attempts',
		identifier: { max: 1, windowSeconds: 15 * MINUTES },
	},
	/**
	 * A signed-in shopper proving it is them, by password or by code, before their sign-in details change.
	 * Counted per account; only somebody signed in to that account can use it up.
	 */
	step_up: {
		counting: 'failures',
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
	},
	/**
	 * Audit rows for tries refused past a limit: one per person (or network) and window, so a stranger
	 * who keeps trying cannot fill a log that is kept for years.
	 */
	refusal_record: {
		counting: 'attempts',
		identifier: { max: 1, windowSeconds: 15 * MINUTES },
	},
	otp_verify: {
		counting: 'failures',
		// The sharp per-challenge cap is the OTP challenge's own five-attempt limit; this is
		// the aggregate guard across challenges.
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
		ip: { max: 100, windowSeconds: 15 * MINUTES },
	},
	/**
	 * Starting a sign-up. Per caller only: whoever starts one has proved nothing about the address,
	 * so a limit on the address would let a stranger use up somebody else's.
	 */
	storefront_register: {
		counting: 'attempts',
		ip: { max: 30, windowSeconds: 1 * HOURS },
	},
	/**
	 * Every code sent by a sign-up, counted for the whole shop, one count for email and one for SMS.
	 * It stands behind `otp_request`, which limits the address and the caller first. It covers every
	 * address, also one that has an account, so reaching it says nothing about an address. Codes for
	 * signing in are not counted here: a customer always gets their code.
	 */
	signup_code: {
		counting: 'attempts',
		shop: { max: 200, windowSeconds: 1 * HOURS },
	},
	otp_request: {
		counting: 'attempts',
		identifier: { max: 5, windowSeconds: 15 * MINUTES },
		ip: { max: 60, windowSeconds: 1 * HOURS },
	},
	password_reset: {
		counting: 'attempts',
		identifier: { max: 5, windowSeconds: 1 * HOURS },
		ip: { max: 30, windowSeconds: 1 * HOURS },
	},
	/** Keyed by customer or asker email and by address, so a new email alone buys nothing. */
	product_question: {
		counting: 'attempts',
		identifier: { max: 5, windowSeconds: 1 * MINUTES },
		ip: { max: 30, windowSeconds: 1 * HOURS },
	},
	stock_alert: {
		counting: 'attempts',
		identifier: { max: 5, windowSeconds: 1 * MINUTES },
		ip: { max: 60, windowSeconds: 1 * HOURS },
	},
	/** Typeahead sends a request per pause, so this only stops scraping. */
	catalog_search: {
		counting: 'attempts',
		ip: { max: 120, windowSeconds: 1 * MINUTES },
	},
	/** Result clicks feed Trending, so one address cannot push a product up the list. */
	search_click: {
		counting: 'attempts',
		ip: { max: 30, windowSeconds: 1 * MINUTES },
	},
	/** Guest carts need no account, so this keeps one address from filling the collection. */
	cart_write: {
		counting: 'attempts',
		ip: { max: 120, windowSeconds: 1 * MINUTES },
	},
	/** A heart press per product; this only stops one address hammering the account list. */
	wishlist_write: {
		counting: 'attempts',
		ip: { max: 120, windowSeconds: 1 * MINUTES },
	},
	/** Anyone may record a choice, so this keeps one address from filling the history. */
	consent_write: {
		counting: 'attempts',
		ip: { max: 30, windowSeconds: 1 * MINUTES },
	},
	/**
	 * Contact Us lands in a staff mailbox, so one sender gets three messages a day and one
	 * address ten (a shared office or phone network still fits).
	 */
	contact_message: {
		counting: 'attempts',
		identifier: { max: 3, windowSeconds: 24 * HOURS },
		ip: { max: 10, windowSeconds: 24 * HOURS },
	},
	/** Media share links: codes are long and random, so this only stops one address trying many. */
	share_open: {
		counting: 'attempts',
		ip: { max: 60, windowSeconds: 1 * MINUTES },
	},
	/** Wrong passwords on one link, and from one address across links (break-it: 20 tries). */
	share_password: {
		counting: 'failures',
		identifier: { max: 10, windowSeconds: 15 * MINUTES },
		ip: { max: 50, windowSeconds: 15 * MINUTES },
	},
	/**
	 * The stop page's personal links (consent brief, 23 Dec 2026): signed and long, so this only stops one address trying
	 * many ("Please try again in a few minutes").
	 */
	offers_link: {
		counting: 'attempts',
		ip: { max: 30, windowSeconds: 1 * MINUTES },
	},
	/** Each guest subscription emails the address, so one address gets three a day and one network twenty an hour. */
	newsletter_subscribe: {
		counting: 'attempts',
		identifier: { max: 3, windowSeconds: 24 * HOURS },
		ip: { max: 20, windowSeconds: 1 * HOURS },
	},
	/** Activation and "verify your email" links: long and random, so this only stops one address trying many. */
	account_link: {
		counting: 'attempts',
		ip: { max: 30, windowSeconds: 15 * MINUTES },
	},
};

/**
 * The one name an address or number is counted under, however it is typed. An email ignores case and
 * spaces around it; a number is its digits, because that is all a message is sent to: spaces, dashes
 * and stray letters would otherwise each give the same phone another budget.
 */
export function codeDestinationKey(destination: string): string {
	return destination.includes('@') ? destination.trim().toLowerCase() : destination.replace(/\D/g, '');
}

export interface RateLimitCounts {
	/** Current count in the window, or `undefined` when the scope is not being counted. */
	identifier?: number;
	ip?: number;
}

export type RateLimitDecision =
	| { allowed: true }
	| {
			allowed: false;
			scope: RateLimitScope;
			/**
			 * Upper bound, not a precise countdown: the counter store reports how many hits
			 * are in the window, not when the window opened. Reporting the whole window is
			 * honest — the caller is never told to retry too early.
			 */
			retryAfterSeconds: number;
	  };

/**
 * Decides whether an action may proceed.
 *
 * The identifier scope is evaluated first so that the sharp, account-specific control is
 * the one a caller runs into, rather than being masked by an address they share with
 * strangers.
 */
export function decideRateLimit(policy: RateLimitActionPolicy, counts: RateLimitCounts): RateLimitDecision {
	if (policy.identifier && counts.identifier !== undefined && counts.identifier >= policy.identifier.max) {
		return { allowed: false, scope: 'identifier', retryAfterSeconds: policy.identifier.windowSeconds };
	}
	if (policy.ip && counts.ip !== undefined && counts.ip >= policy.ip.max) {
		return { allowed: false, scope: 'ip', retryAfterSeconds: policy.ip.windowSeconds };
	}
	return { allowed: true };
}
