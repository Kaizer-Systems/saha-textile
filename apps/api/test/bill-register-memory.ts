/**
 * The register of supplier papers and the day a reverse-charge bill's tax counts on, for a test that is not about
 * them: no paper was seen before and no payment moves a tax day. Each has tests of its own.
 */
export const OPEN_REGISTER = {
	paperKeys: async () => [],
	photoKeys: async () => [],
	refuseIfSeen: async () => undefined,
	hold: async () => undefined,
	release: async () => undefined,
	guarded: async <T>(_own: unknown, work: () => Promise<T>) => work(),
	explain: async () => undefined,
	rethrow: () => (error: unknown) => {
		throw error;
	},
} as never;

export const STILL_TAX_DAY = { follow: async () => undefined, inFiledReturn: async () => false } as never;
