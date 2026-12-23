import { Component, computed, inject, signal, viewChild } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveOffcanvas, NgbOffcanvas, type NgbOffcanvasRef } from '@ng-bootstrap/ng-bootstrap';

import { LeaveForm } from './leave-form';

import type { LeavePick } from '@saha-textile/contracts';

/** What a calendar opens the leave panel with. */
export interface LeavePanelOpen {
	/** The panel's title: "Ask for leave · Rina Das", "Apply leave for someone". */
	title: string;
	/** Its title when Save applies at once (the person signed in may change days): "Apply leave · Rina Das". */
	titleDirect?: string;
	titleParams?: Record<string, unknown>;
	/** Where it was opened from, its first line. */
	note: string;
	mode: 'self' | 'someone';
	employeeId: string;
	/** The employee picker (the week roster's); a person's own calendar has the person already. */
	picker: boolean;
	days: readonly LeavePick[];
	withReason: boolean;
}

/**
 * The leave form in a panel from the right (Portal Animation Brief section 15, L A; P14, P14b): opened from a
 * person's calendar with the days picked there, or from the week roster with the person and the cells picked; the
 * month to pick on is left out, the days come filled in.
 */
@Component({
	selector: 'app-leave-panel',
	imports: [TranslocoModule, LeaveForm],
	templateUrl: './leave-panel.html',
	host: { style: 'display: contents' },
})
export class LeavePanel {
	readonly active = inject(NgbActiveOffcanvas);
	readonly opened = signal<LeavePanelOpen | null>(null);
	readonly employeeId = signal('');
	private readonly form = viewChild(LeaveForm);
	readonly title = computed(() => {
		const o = this.opened();
		return o?.titleDirect && this.form()?.outcome().kind === 'direct' ? o.titleDirect : (o?.title ?? '');
	});

	show(open: LeavePanelOpen): void {
		this.opened.set(open);
		this.employeeId.set(open.employeeId);
	}
}

/** Opens the leave panel from the right, filled in; its result settles when it is saved (or dismissed). */
export function openLeavePanel(offcanvas: NgbOffcanvas, open: LeavePanelOpen): NgbOffcanvasRef {
	const ref = offcanvas.open(LeavePanel, {
		position: 'end',
		panelClass: 'cal-leave-panel',
		ariaLabelledBy: 'lv_panel_title',
	});
	(ref.componentInstance as LeavePanel).show(open);
	return ref;
}
