import { describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import type { StartupTaskDefinition } from '../src/infra/cluster/startup-tasks';
import { BooksCatchUpService } from '../src/ledger/books-catch-up';
import { MediaProfilesService } from '../src/media/media-profiles.service';
import { MediaService } from '../src/media/media.service';

/**
 * The API's start-up work goes through the start-up task registry (droplet brief round 3, §1.6), each task saying why
 * two copies may run it at once. Each service registers in onModuleInit and its task runs the service's own step.
 */
const cases = [
	{
		type: BooksCatchUpService,
		name: 'ledger-receipt-tds-legs',
		safeTwice: 'keyed',
		step: 'postMissingTdsLegsAtStart',
	},
	{ type: CompanyService, name: 'company-books-start', safeTwice: 'versioned', step: 'settleBooksStartAtStart' },
	{ type: MediaService, name: 'media-roles', safeTwice: 'keyed', step: 'reconcileRolesAtStart' },
	{ type: MediaProfilesService, name: 'media-image-profiles', safeTwice: 'keyed', step: 'reconcileProfilesAtStart' },
] as const;

describe('start-up tasks registered by API services', () => {
	it.each(cases)(
		'$name: registered as $safeTwice, running the service’s own step',
		async ({ type, name, safeTwice, step }) => {
			const startup = { register: vi.fn() };
			const service = Object.assign(Object.create(type.prototype) as Record<string, unknown>, {
				startup,
				[step]: vi.fn(async () => undefined),
			}) as unknown as { onModuleInit(): void } & Record<string, unknown>;
			service.onModuleInit();
			const task = startup.register.mock.calls[0]?.[0] as StartupTaskDefinition;
			expect(task).toMatchObject({ name, safeTwice });
			await task.run({ releaseId: 'release-1', signal: new AbortController().signal });
			expect(service[step]).toHaveBeenCalledOnce();
			// Composed without the registry (a script or the worker): nothing to register with.
			Object.assign(service, { startup: null }).onModuleInit();
		},
	);
});
