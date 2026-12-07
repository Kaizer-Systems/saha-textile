import { z } from 'zod';

import './zod-jitless';

describe('zod under the console’s Content Security Policy', () => {
	it('is told not to compile parsers with eval, before any schema is made, and still parses', () => {
		expect(z.config().jitless).toBe(true);
		expect(z.object({ a: z.number() }).parse({ a: 1 })).toEqual({ a: 1 });
	});
});
