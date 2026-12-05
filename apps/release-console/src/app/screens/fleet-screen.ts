import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { map } from 'rxjs';

import { FleetContainer } from './fleet-container';
import { FleetHome } from './fleet-home';
import { FleetContainers, FleetServer } from './fleet-server';
import { Viewport } from '../kit/viewport';

const CONTAINER = /^saha-textile-[a-z0-9-]+$/;
/** A server's name as its agent gives it (`mac`: the environment's only or first machine). */
const SERVER = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** Where in Fleet the address points: a server, its Containers list on the phone, a container. */
interface At {
	server: string | null;
	list: boolean;
	container: string | null;
}

/**
 * Run › Servers › Fleet (Servers Anywhere brief D2.1, D2.3, D2.4; phone P1, P3, P4, P5): Fleet Command,
 * one server by its name (`?server=app-1`; `mac` is this Mac, or the environment's only or first server),
 * its containers on the phone (`&list=containers`) and one container (`&container=saha-textile-api`).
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
				[server]="at().server ?? 'mac'"
				(back)="vp.phone() ? go({ container: null, list: 'containers' }) : go({ container: null, list: null })"
			/>
		} @else if (at().list && vp.phone() && at().server; as s) {
			<rc-fleet-containers
				[server]="s"
				(back)="go({ list: null })"
				(container)="go({ container: $event })"
			/>
		} @else if (at().server; as s) {
			<rc-fleet-server
				[server]="s"
				(back)="go({ server: null, list: null })"
				(container)="go({ container: $event })"
				(list)="go({ list: 'containers' })"
			/>
		} @else {
			<rc-fleet-home
				(server)="go({ server: $event })"
				(container)="go({ server: $event.server, container: $event.name })"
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
		const server = q?.get('server') ?? '';
		return {
			server: SERVER.test(server) ? server : null,
			list: q?.get('list') === 'containers',
			container: CONTAINER.test(container) ? container : null,
		};
	});

	/** Opens another Fleet page, keeping the rest of the address (the screen's tab). */
	protected go(params: Record<string, string | null>): void {
		void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge' });
	}
}
