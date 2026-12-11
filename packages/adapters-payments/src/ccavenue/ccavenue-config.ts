import { z } from 'zod';

/**
 * CCAvenue allows 100 characters for a return URL and prints letters, digits, `/` and `_` as
 * its path characters. The value travels unescaped inside a `name=value&` string, so `&`, `=`,
 * a query and a fragment are all refused.
 */
const MAX_RETURN_URL_LENGTH = 100;

const withoutTrailingSlash = (value: string): string => value.replace(/\/$/, '');

/** This computer: the only hosts a local stack may name instead of CCAvenue (the gateway simulator). */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An http or https address on this computer. */
export const isLoopbackUrl = (url: URL): boolean =>
	(url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTNAMES.has(url.hostname);

/**
 * A bare host only. The kits' raw IP and `.ae` addresses are refused. With `loopback`, a host on
 * this computer is accepted too, so a local stack can talk to the gateway simulator by settings alone.
 */
const ccavenueHost = (loopback: boolean) =>
	z
		.string()
		.refine(
			(value) => {
				if (!URL.canParse(value)) return false;
				const url = new URL(value);
				if (url.origin !== withoutTrailingSlash(value)) return false;
				if (url.protocol === 'https:' && url.hostname.endsWith('.ccavenue.com')) return true;
				return loopback && isLoopbackUrl(url);
			},
			{ message: 'must be an https host on ccavenue.com' },
		)
		.transform(withoutTrailingSlash);

const returnUrl = (loopback: boolean) =>
	z
		.string()
		.max(MAX_RETURN_URL_LENGTH)
		.refine(
			(value) => {
				if (!URL.canParse(value) || /[&=?#\s]/.test(value)) return false;
				const url = new URL(value);
				const secure = url.protocol === 'https:' || (loopback && isLoopbackUrl(url));
				return secure && /^[A-Za-z0-9/_]+$/.test(url.pathname);
			},
			{ message: 'must be an https URL with no query or fragment, and a path of letters, digits, / and _' },
		);

const ccavenueGatewayConfig = (loopback: boolean) =>
	z.object({
		merchantId: z.string().regex(/^\d+$/, 'must be numeric'),
		accessCode: z.string().regex(/^\S+$/, 'must not contain spaces'),
		workingKey: z.string().regex(/^\S{32}$/, 'must be the 32-character key from M.A.R.S'),
		/** The payment page host, for example `https://test.ccavenue.com`. */
		baseUrl: ccavenueHost(loopback),
		/** The merchant API host, for example `https://apitest.ccavenue.com`. */
		apiUrl: ccavenueHost(loopback),
		/** The one return address registered with the bank. */
		returnUrl: returnUrl(loopback),
		timeoutMs: z.number().int().positive().default(15_000),
	});

export type CcavenueConfig = z.infer<ReturnType<typeof ccavenueGatewayConfig>>;

export type CcavenueGatewayOptions = z.input<ReturnType<typeof ccavenueGatewayConfig>> & {
	fetch?: typeof fetch;
	/**
	 * A local stack only (never a server: the API passes `false` on every deployment): the hosts and the
	 * return address may also be on this computer, where the gateway simulator plays CCAvenue.
	 */
	loopbackHosts?: boolean;
};

/** Names the bad settings and never repeats a value, because boot errors reach container logs. */
export function parseCcavenueConfig(options: CcavenueGatewayOptions): CcavenueConfig {
	const parsed = ccavenueGatewayConfig(options.loopbackHosts === true).safeParse(options);
	if (parsed.success) return parsed.data;
	const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
	throw new Error(`CCAvenue configuration is invalid: ${names}`);
}
