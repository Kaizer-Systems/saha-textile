import {
	DestroyRef,
	DOCUMENT,
	type EnvironmentProviders,
	inject,
	NgZone,
	provideEnvironmentInitializer,
	type Renderer2,
	RendererFactory2,
} from '@angular/core';

/**
 * A field the admin disabled stays disabled when somebody takes `disabled` out of the page with the browser's tools.
 *
 * Angular writes `disabled` once and doesn't look again, so a field opened in that way could be typed in, and its form
 * took the value and sent it. Every element is drawn by a renderer, and here each renderer notes which elements the
 * admin itself disabled. One that is opened by anything else is disabled again before anybody can type in it, and a
 * value that a script sends to it in the same breath never reaches the form. The admin opens a field through the same
 * renderer, so that works at once, also in a pop-up or a list drawn later; no form has to do anything for it.
 *
 * It is a convenience, no protection: anybody can write a request by hand. What may be saved is the API's to decide, for
 * every field (docs/governance/engineering-standards.md).
 */
class DisabledStays {
	/** What the admin disabled and has not opened since. */
	private readonly kept = new WeakSet<Element>();
	private readonly watched = new WeakSet<Renderer2>();

	/** The renderer, telling what it disables and opens; one that is asked for again is the same one. */
	watch(renderer: Renderer2): Renderer2 {
		if (this.watched.has(renderer)) return renderer;
		this.watched.add(renderer);
		const { setProperty, setAttribute, removeAttribute } = renderer;
		const note = (element: Element, name: string, disabled: boolean) => {
			if (name !== 'disabled') return;
			// A link has no such state: `disabled` on one only changes how it looks.
			if (disabled && name in element) this.kept.add(element);
			else this.kept.delete(element);
		};
		// The note comes first: whoever hears of the change already finds what the admin wants.
		renderer.setProperty = (element, name, value) => {
			note(element, name, !!value);
			setProperty.call(renderer, element, name, value);
		};
		renderer.setAttribute = (element, name, value, namespace) => {
			note(element, name, true);
			setAttribute.call(renderer, element, name, value, namespace);
		};
		renderer.removeAttribute = (element, name, namespace) => {
			note(element, name, false);
			removeAttribute.call(renderer, element, name, namespace);
		};
		return renderer;
	}

	/** Disables again whatever was opened by anything but the admin. */
	readonly closeAgain = (changes: readonly Pick<MutationRecord, 'target'>[]): void => {
		for (const { target } of changes) {
			const field = target as HTMLInputElement;
			if (!field.disabled && this.kept.has(field)) field.disabled = true;
		}
	};

	/** Stops what a script sends to a disabled field, to one in a disabled group of fields, or for a disabled row. */
	readonly stop = (event: Event): void => {
		const at = event.target instanceof Element ? event.target.closest('button, input, select, textarea') : null;
		// In a list also the row that was chosen: it stands in the list, so the way up begins with it.
		const row = at instanceof HTMLSelectElement ? at.selectedOptions[0] : null;
		for (let held = row ?? at; held; held = held.parentElement)
			if (this.kept.has(held)) {
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
	};
}

/** One line in the app's providers, for every field of every screen (`DisabledStays`). */
export function provideDisabledStays(): EnvironmentProviders {
	return provideEnvironmentInitializer(() => {
		const stays = new DisabledStays();
		const factory = inject(RendererFactory2);
		const draw = factory.createRenderer;
		factory.createRenderer = (host, type) => stays.watch(draw.call(factory, host, type));

		const doc = inject(DOCUMENT);
		const end = new AbortController();
		const changes = new MutationObserver(stays.closeAgain);
		// Outside Angular: none of it changes what a screen shows, so no screen is checked again for it.
		inject(NgZone).runOutsideAngular(() => {
			changes.observe(doc, { subtree: true, attributeFilter: ['disabled'] });
			for (const type of ['input', 'change', 'click'])
				doc.addEventListener(type, stays.stop, { capture: true, signal: end.signal });
		});
		inject(DestroyRef).onDestroy(() => {
			changes.disconnect();
			end.abort();
		});
	});
}
