import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbConfig, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';

import { RolePage } from './role-page';

/** The question before saving a role, when it could not be asked whether somebody keeps a "See" being taken out. */

describe('saving a role people hold, with a See taken out', () => {
	it('says that it could not be checked who keeps it, never the same as "nobody"', async () => {
		const seeKept = vi
			.fn()
			.mockReturnValueOnce(throwError(() => new Error('down')))
			.mockReturnValueOnce(of({ people: 0 }));
		const role = {
			id: 'manager',
			key: 'manager',
			label: 'Manager',
			description: null,
			baseRole: 'staff',
			isSystem: false,
			permissions: ['tag.index', 'tag.create'],
		};
		const person = { id: 'u1', firstName: null, surname: null, displayName: 'Meera', email: null };
		TestBed.configureTestingModule({
			imports: [
				RolePage,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: AdminRolesGateway, useValue: { seeKept } },
				{
					provide: AdminUsersGateway,
					useValue: {
						roles: () => of([role]),
						// Two pages of one person each: everyone who holds the role is named.
						people: ({ page }: { page: number }) =>
							of({ items: [{ ...person, id: `u${page}` }], meta: { total: 2 } }),
					},
				},
				{ provide: LocationsGateway, useValue: {} },
				{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
				{ provide: NotificationService, useValue: {} },
				{ provide: ErrorService, useValue: {} },
				{
					provide: AuthStore,
					useValue: {
						permissions: () => ['role.update', 'admin_user.index', 'tag.index', 'tag.create'],
						administrator: () => true,
						user: () => ({ id: 'me', role: 'admin' }),
					},
				},
				{
					provide: ActivatedRoute,
					useValue: {
						paramMap: of(convertToParamMap({ id: 'manager' })),
						queryParamMap: of(convertToParamMap({})),
					},
				},
			],
		});
		TestBed.overrideComponent(RolePage, {
			set: { imports: [TranslocoTestingModule], schemas: [NO_ERRORS_SCHEMA] },
		});
		// The question closes at once, so nothing of it is left to finish after the test.
		TestBed.inject(NgbConfig).animation = false;
		const fixture = TestBed.createComponent(RolePage);
		fixture.componentRef.setInput('mode', 'edit');
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		const page = fixture.componentInstance;
		expect([page.holderCount(), page.holdersQuery.data()?.map(({ id }) => id)]).toEqual([2, ['u1', 'u2']]);
		const tick = page
			.modules()
			.flatMap((module) => module.ticks)
			.find((one) => one.code === 'tag.index');
		page.toggle(tick as never, false);
		const asked = () => {
			page.submit();
			fixture.detectChanges();
			TestBed.tick();
			const windows = [...document.querySelectorAll('ngb-modal-window')];
			return windows.at(-1)?.querySelector('#role_keep_see_unread')?.textContent?.trim();
		};
		expect(asked()).toBe('ur_role_keep_see_unread');
		TestBed.inject(NgbModal).dismissAll();
		expect(asked()).toBeUndefined();
		TestBed.inject(NgbModal).dismissAll();
	});
});
