import { describe, expect, it, vi } from 'vitest';

/**
 * As in controller-metadata.test.ts: the devices' and push's classes declare their constructor types even when those
 * classes are missing (a module cycle), falling back to Object instead of failing.
 */
vi.mock('../accounts/accounts-store.js', async (load) => ({ ...(await load<object>()), AccountsStore: undefined }));
vi.mock('../accounts/account-codes.js', async (load) => ({ ...(await load<object>()), AccountCodes: undefined }));
vi.mock('../store/console-store.js', async (load) => ({ ...(await load<object>()), ConsoleStore: undefined }));
vi.mock('../lock/lock.service.js', async (load) => ({ ...(await load<object>()), LockService: undefined }));
vi.mock('../keys/key-source.js', async (load) => ({ ...(await load<object>()), KeySourceService: undefined }));
vi.mock('../local/local-alerts.js', async (load) => ({ ...(await load<object>()), LocalAlerts: undefined }));
vi.mock('../push/push.service.js', async (load) => ({ ...(await load<object>()), PushService: undefined }));
vi.mock('./devices-store.js', async (load) => ({ ...(await load<object>()), DevicesStore: undefined }));
vi.mock('./devices.service.js', async (load) => ({ ...(await load<object>()), DevicesService: undefined }));
vi.mock('./device-joins.js', async (load) => ({ ...(await load<object>()), DeviceJoins: undefined }));
vi.mock('../server-mode/public-address.js', async (load) => ({ ...(await load<object>()), PublicAddress: undefined }));

vi.mock('../accounts/accounts.service.js', async (load) => ({ ...(await load<object>()), AccountsService: undefined }));

describe('the devices’ and push’s metadata without what they are given', () => {
	it('declares Object for each missing type', async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { DevicesController } = await import('./devices.controller.js');
		const { PushController } = await import('../push/push.controller.js');
		const { DevicesService } = await vi.importActual<typeof import('./devices.service.js')>('./devices.service.js');
		const { DevicesStore } = await vi.importActual<typeof import('./devices-store.js')>('./devices-store.js');
		const { PushService } =
			await vi.importActual<typeof import('../push/push.service.js')>('../push/push.service.js');
		expect(types(DevicesController)).toEqual([Object]);
		const { DeviceJoinsController } = await import('./device-joins.controller.js');
		const { DeviceJoins } = await vi.importActual<typeof import('./device-joins.js')>('./device-joins.js');
		expect(types(DeviceJoinsController)).toEqual([Object, Object]);
		expect(types(DeviceJoins)).toEqual(Array(7).fill(Object));
		// The accounts' own classes, which need the devices' and the push's (accounts brief, 25 Dec 2026).
		const { AccountsController } = await import('../accounts/accounts.controller.js');
		const { WhoInterceptor } = await import('../lock/who.interceptor.js');
		const { AccountsService } = await vi.importActual<typeof import('../accounts/accounts.service.js')>(
			'../accounts/accounts.service.js',
		);
		expect(types(AccountsController)).toEqual([Object]);
		expect(types(WhoInterceptor)).toEqual([Object]);
		expect(types(AccountsService)).toEqual(Array(7).fill(Object));
		expect(types(PushController)).toEqual([Object, Object, Object, Object]);
		expect(types(DevicesService)).toEqual(Array(6).fill(Object));
		expect(types(DevicesStore)).toEqual([Object]);
		expect(types(PushService)).toEqual([Object, Object, Object, Object, Object]);
	}, 20_000);
});
