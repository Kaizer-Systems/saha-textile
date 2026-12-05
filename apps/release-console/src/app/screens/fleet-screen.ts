import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { map } from 'rxjs';

import { FleetContainer } from './fleet-container';
import { FleetHome } from './fleet-home';
import { FleetContainers, FleetServer } from './fleet-server';
import { Viewport } from '../kit/viewport';

const CONTAINER = /^saha-textile-[a-z0-9-]+$/;

/** Where in Fleet the address points: a server (this Mac), its Containers list on the phone, a container. */
interface At {
	server: boolean;
	list: boolean;
	container: string | null;
}

/**
 * Run › Servers › Fleet for the environment on this computer (Servers Anywhere brief D2.1, D2.3, D2.4;
 * phone P1, P3, P4, P5): Fleet Command, this Mac (`?server=mac`), its containers on the phone
 * (`&list=containers`) and one container (`&container=saha-textile-api`). Servers join with their
 * agent (C2).
 */
@Component({
	selector: 'rc-fleet-screen',
	imports: [FleetHome, FleetServer, FleetContainers, FleetContainer],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (at().container; as c) {
			<rc-fleet-container
				[name]="c"
				(back)="vp.phone() ? go({ container: null, list: 'containers' }) : go({ container: null, list: null })"
			/>
		} @else if (at().server && at().list && vp.phone()) {
			<rc-fleet-containers
				(back)="go({ list: null })"
				(container)="go({ container: $event })"
			/>
		} @else if (at().server) {
			<rc-fleet-server
				(back)="go({ server: null, list: null })"
				(container)="go({ container: $event })"
				(list)="go({ list: 'containers' })"
			/>
		} @else {
			<rc-fleet-home
				(server)="go({ server: 'mac' })"
				(container)="go({ server: 'mac', container: $event })"
			/>
		}
	`,
})
export class FleetScreen {
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	private readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q)), {
		initialValue: null,
	});
	protected readonly at = computed<At>(() => {
		const q = this.params();
		const container = q?.get('container') ?? '';
		return {
			server: q?.get('server') === 'mac',
			list: q?.get('list') === 'containers',
			container: CONTAINER.test(container) ? container : null,
		};
	});

	/** Opens another Fleet page, keeping the rest of the address (the screen's tab). */
	protected go(params: Record<string, string | null>): void {
		void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge' });
	}
}
