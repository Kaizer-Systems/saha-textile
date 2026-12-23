import { Directive, computed, input } from '@angular/core';

/** An Iconify image address: `tabler/rocket`, `logos/digital-ocean-icon`. */
export const iconifySrc = (name: string): string => `https://api.iconify.design/${name}.svg`;

/**
 * A kit icon, `<i class="ic" rcIc="tabler/rocket">`: the outline is a mask, so it takes the kit's
 * gradient and glow (or the colour its class gives it) exactly as in the approved frames.
 */
@Directive({
	selector: 'i[rcIc]',
	host: { 'aria-hidden': 'true', '[style.--i]': 'mask()' },
})
export class KitIconDirective {
	readonly rcIc = input.required<string>();
	protected readonly mask = computed(() => `url("${iconifySrc(this.rcIc())}")`);
}
