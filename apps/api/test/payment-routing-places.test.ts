import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AdminPaymentRoutingController } from '../src/fx/fx.controller';
import { PLACE_KEY } from '../src/locations/place.decorator';

/** Which gateway takes the shop's money, and which bank that money goes to, is one choice for the whole company. */
describe('Settings › Payment method’s routes', () => {
	const read = (key: string, handler: 'view' | 'save') =>
		new Reflector().get<unknown>(key, AdminPaymentRoutingController.prototype[handler]);

	it('are changed only by someone who may edit settings and works at every location', () => {
		expect(read(PERMISSIONS_KEY, 'save')).toEqual(['setting.edit']);
		expect(read(PLACE_KEY, 'save')).toEqual([{ how: 'every', need: 'act' }]);
	});

	it('are read by whoever sees settings, at any location', () => {
		expect(read(PERMISSIONS_KEY, 'view')).toEqual(['setting.index']);
		expect(read(PLACE_KEY, 'view')).toBeUndefined();
	});
});
