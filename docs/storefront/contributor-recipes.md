---
title: Storefront contributor recipes
description: Step-by-step recipes for routes, server queries, client state, translations and server-safe UI.
status: scaffolded
audience: [beginner, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/pages
    - apps/storefront/src/app/features
    - apps/storefront/src/app/data-access
    - apps/storefront/src/app/core/state
    - apps/storefront/src/app/core/guards
    - apps/storefront/src/app/core/navigation/quiet-pages.ts
    - apps/storefront/src/app/core/i18n/locale.ts
    - apps/storefront/src/app/shared/pipes/fit-slides.pipe.ts
    - apps/storefront/src/app/shared/directives/search-from-start.directive.ts
    - apps/storefront/src/app/shared/directives/server-slides.directive.ts
    - apps/storefront/src/app/shared/ui/day-box/day-box.ts
    - apps/storefront/src/app/shared/ui/time-box/time-box.ts
    - apps/storefront/src/app/shared/ui/menu/menu.ts
---

# Storefront contributor recipes

Each recipe is a step-by-step checklist for one common storefront change. Choose the smallest recipe that covers the change and follow its steps in order.

## Recipe: add a customer page

**Use when:** the shop needs another stable customer URL.

1. Choose the file-based URL shape under `src/app/pages`, without a locale segment. The router's base serves it at `/en/…` and `/bn/…`, so links to it are written locale-free too (`/cart`, never `/en/cart`).
2. Build the real feature under `src/app/features`; keep the page entry thin.
3. Add `routeMeta` only for required guards or route behaviour: `AuthGuard` for a page that needs a signed-in shopper, `guestOnlyGuard` for a sign-in screen. A page named like its folder becomes that folder's layout, so give a page inside a folder an `index.page.ts`.
4. Reuse the shared layout rather than rebuilding header/footer composition.
5. Verify direct SSR request, hydrated navigation, browser back/forward, and unknown parameters.
6. Add metadata/SEO behaviour when the route is indexable. A customer-only page goes in `PRIVATE_PREFIXES` (`core/i18n/locale.ts`) so it gets `noindex` and no language alternates.
7. A page where the shopper must not be interrupted (paying, signing in, answering a link) goes in `QUIET_PATHS` (`core/navigation/quiet-pages.ts`), which keeps the newsletter and event popups off it.

**Done means:** the URL works on refresh, not only after navigating from the home page.

## Recipe: add a slider of cards

**Use when:** a row shows several cards in an Owl slider. The rule behind it is described in [Card sliders](./overview.md#card-sliders).

1. Pass the slider's settings through `fitSlides`: `[options]="slider | fitSlides: cards.length"` (`shared/pipes/fit-slides.pipe.ts`).
2. Leave single-picture sliders (the hero, the product photo) out of it.
3. Import `ServerSlidesDirective` (`shared/directives/server-slides.directive.ts`) beside `CarouselModule`, so the browser starts from the slides the server drew.
4. Check the row with two cards, with six and with twenty at 390, 768 and 1440 px: the cards keep the width the screen gives them, and a row whose cards all fit shows no arrows, dots or repeated cards.

## Recipe: add a header menu entry

**Use when:** the header needs another fixed link. Categories are added by the live category tree; see [Header menu](./overview.md#header-menu).

1. Add the entry to `shared/data/menu.ts` with a translation key in both locale files.
2. Do not write a product or post slug into it: it goes stale when the catalogue changes.

## Recipe: add a server-owned reader

**Use when:** the API is authoritative for a list or record.

1. Confirm the response contract in `packages/contracts`.
2. Add a method to the owning `data-access/services` service.
3. Add or extend an `injectQuery` function with a stable key.
4. Enable it only after required identifiers exist.
5. Handle pending, error, empty, success, and refetch states in the feature.
6. Test with SSR and browser navigation.

```ts title="Shape, not a project-specific endpoint"
export function injectExampleQuery(id: Signal<string | undefined>) {
	return injectQuery(() => ({
		queryKey: ['example', id()],
		enabled: Boolean(id()),
		queryFn: () => exampleService.getById(id()!),
	}));
}
```

The non-null assertion keeps the example short. In project code, narrow the identifier before invoking the service, or structure the query function so TypeScript can prove it exists.

## Recipe: add a client-owned workflow

**Use when:** the browser owns the state. Choose its owner first; the rules are in [State and data ownership](./state-and-data.md#decision-table).

| The state                                                          | Owner                            |
| ------------------------------------------------------------------ | -------------------------------- |
| A record the server owns                                           | A query or mutation, not a store |
| A value only one component needs                                   | Local signal or form state       |
| A small state object that several components read                  | SignalStore                      |
| Many events, optimistic transitions, effects and derived selectors | Classic NgRx store and effects   |

For a classic NgRx workflow:

1. Define state and event payloads.
2. Keep reducers pure.
3. Put side effects in effects.
4. Expose selectors rather than raw state shape.
5. Decide whether persistence is safe and necessary.
6. Cover reducer transitions and effect outcomes.

## Recipe: add a browser-only enhancement

**Use when:** a feature needs `window`, `document`, browser storage or a DOM-dependent library.

1. Render a stable server-safe baseline.
2. Inject `PLATFORM_ID`.
3. Guard only the browser-dependent operation. `afterNextRender` is not a guard on its own: the storefront's server renderer runs those callbacks too, so check `isPlatformBrowser` inside them before touching `localStorage` or `window`.
4. Avoid accessing browser globals during field initialization.
5. Verify server render and hydration without console errors.
6. Respect reduced motion and keyboard/touch input.

## Recipe: add or change a translation

**Use when:** interface text is added or reworded.

1. Use semantic translation keys for interface chrome rather than copying visible English into templates.
2. Update every active locale file in the same change.
3. Verify parameter interpolation and plural behaviour.
4. Test narrow layouts because translated strings expand.
5. Run `pnpm check:i18n-parity`.

Catalogue option, add-on, attribute, taxonomy and measurement labels are data. Render those values directly, and do not create Transloco keys for them.

## Recipe: capitalise a name or an address line

**Use when:** a form takes a person's name, a business's name or an address line.

1. On a reactive form's `input` of a person's or a business's name, put `appTitleCase` (`shared/directives/title-case.directive.ts`); on an address line (street, landmark, city) put `appTitleCase="address"`, which keeps linking words such as near, opposite and the small.
2. The shop's address form and checkout call `titleCaseWords` and `addressCaseWords` from `@saha-textile/core-domain/title-case` in their own blur handlers instead; their fields carry `autocapitalize="words"` by hand.
3. Leave it off email, PIN code, GSTIN and phone fields.
4. Add the field to `shared/directives/title-case-fields.spec.ts`. The rules are described in [Addresses and country data](../business-flows/addresses-and-geo-data.md#capitals-in-names-and-addresses).

## Recipe: use a theme dropdown with a search box

**Use when:** a form picks from a long list, such as the phone codes, with `select2`.

1. Import `Select2` and, beside it, `SearchFromStartDirective` (`shared/directives/search-from-start.directive.ts`).
2. Nothing goes in the template: the directive sits on every `select2` of that component. The list opens scrolled to the chosen line, and the directive takes it back to its first line whenever the search words change, so the first match is in sight.

## Recipe: ask for a day or a time

**Use when:** a shopper chooses a day, or a time of day. No date or time is ever typed ([Engineering standards](../governance/engineering-standards.md#dates-are-picked-never-typed)).

1. Import `DayBox` (`shared/ui/day-box/day-box.ts`) or `TimeBox` (`shared/ui/time-box/time-box.ts`) in the page that needs it. Their code and styles load with that page only, so never import them in the layout or the header.
2. Bind the page's own signal with `[(value)]`: a day is `YYYY-MM-DD`, a time is `HH:MM` in India, every 15 minutes.
3. Give the day box its `first` and `last` day, and the time box its `first` time when the chosen day is today. They come from the API's answer and from the server's clock (`ShopEvents.now()`), never from the shopper's device. Where the last day is so many days ahead by a rule of its own, give them as `ahead` too: the calendar's line names them. `nextQuarter` (`shared/ui/time-box/quarter-hours.ts`) gives the next time still to come.
4. Let the form judge the value by the same limits before it is sent, and have the API judge it again with `DateRulesService.check`.
5. A label names the day box with `for` and its `boxId`; a time list is named by the label's `id` in `labelId`.

The gift card page is the example.

## Recipe: render a repeated collection

**Use when:** a template repeats rows with `@for`.

1. Track a stable domain id when the record has one; cart lines use `item.id`.
2. Use the positional index only for presentation lists with no unique identity, such as source-authored notices or menu fragments.
3. Never track a value known to repeat, such as a path or display label, merely because it is convenient.
4. Exercise duplicate-looking records so Angular's duplicate-key diagnostic cannot hide behind ideal fixture data.

## Pull-request checklist

- [ ] The change lives in the correct directory and layer.
- [ ] External data has a typed, validated contract boundary.
- [ ] JSON-backed behaviour is labelled and not mistaken for a backend capability.
- [ ] The page works on a direct server-rendered request and on browser navigation.
- [ ] Loading, error, empty, and success states are intentional.
- [ ] Repeated templates have a stable, non-duplicating track key.
- [ ] Keyboard, touch, focus, and reduced-motion behaviour work.
- [ ] Every changed file is at 100% coverage: `pnpm coverage -- storefront` lists none of them among its files with missed lines. CI fails a workspace below the floor in `scripts/coverage.mjs`.
- [ ] Colours and text reach 4.5 : 1 in light and dark mode.
- [ ] The portal page's status, sources and verification date match the changed behaviour.
