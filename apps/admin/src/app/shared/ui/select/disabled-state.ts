import { SIGNAL, signalSetFn } from '@angular/core/primitives/signals';

import { Select2 } from 'ng-select2-component';

/**
 * A theme dropdown that its form disabled shows it, and nothing can be picked in it.
 *
 * ng-select2 keeps that state twice: the form's control tells it through `setDisabledState`, which only keeps the list
 * shut, while its class, what a screen reader hears and its clear button follow the `[disabled]` input alone. So a list
 * disabled by `control.disable()` couldn't be opened and looked as if it could. Here the input follows the control, and
 * there is one state. A control tells its list again whenever it is enabled or disabled.
 *
 * The shut list stands in the page all the same, only hidden: whoever shows it with the browser's tools could click one
 * of its rows, and the library asked no more. Its handlers for a row, the clear button, "all" and the keys do nothing
 * now while the list is disabled (`provideDisabledStays` does the same for the browser's own fields).
 */
type SetDisabledState = (this: Select2, disabled: boolean) => void;
type Handler = (this: Select2, ...given: unknown[]) => void;

const HANDLERS = ['click', 'reset', 'selectAll', 'keyDown'] as const;

/** The library's own handlers, kept so the adjustment is made once however often it is asked for. */
let own: (Record<(typeof HANDLERS)[number], Handler> & { setDisabledState: SetDisabledState }) | null = null;

export function applyDisabledState(): void {
	const library = Select2.prototype as unknown as NonNullable<typeof own>;
	const { setDisabledState, click, reset, selectAll, keyDown } = library;
	const kept = (own ??= { setDisabledState, click, reset, selectAll, keyDown });
	library.setDisabledState = function showsIt(this: Select2, disabled: boolean): void {
		kept.setDisabledState.call(this, disabled);
		signalSetFn(this.disabled[SIGNAL], disabled);
	};
	for (const name of HANDLERS)
		library[name] = function whileOpen(this: Select2, ...given: unknown[]): void {
			if (!this.disabledState) kept[name].apply(this, given);
		};
}
