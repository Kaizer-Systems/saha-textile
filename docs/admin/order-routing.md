---
title: Order routing
description: Settings › Order routing and its three choices, how a courier order's ships-from location is worked out from free stock, the Ships from card and Assign location on the order page, and stock requests made from Create order.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: order routing ships from assign location split two parcels not assigned manager decides default stock location ships online orders free stock after a transfer request stock nearest city district State routeOrder auto auto_no_split manual
source_of_truth:
    - packages/contracts/src/order-routing.ts
    - packages/core-domain/src/locations/order-routing.ts
    - packages/core-domain/src/orders/places.ts
    - packages/core-domain/src/locations/stock-location.ts
    - apps/api/src/routing
    - apps/api/src/admin-orders/order-stock.ts
    - apps/api/src/admin-orders/admin-cart.service.ts
    - apps/admin/src/app/features/setting/order-routing
    - apps/admin/src/app/features/order/details/order-ships-from.ts
    - apps/admin/src/app/features/order/create-order/order-stock-popup.ts
---

# Order routing

Order routing decides which location a courier order is sent from. It runs for every order the website takes and every order made on Create order, at the moment the order is saved, and its answer decides where the order's pieces are kept. A counter sale is never routed: it sells from the store it is made in. Managers set the rule on **Settings › Order routing** and change one order's answer on its **Ships from** card.

## Concepts

| Word                   | Meaning                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shipping location      | An active location that holds stock and has **Ships online orders** on. Only these are counted. See [Locations](./locations.md).                           |
| Free pieces            | On hand, less held pieces, less pieces kept for other orders, at one location.                                                                             |
| Stocked line           | An order line that keeps stock. A made-to-order line and a set's own line keep none and are not routed; a set's pieces are lines of their own.             |
| Ships-from location    | The order's main place (`shipsFromLocationId`): the first parcel's.                                                                                        |
| A line's own place     | On an order that goes from several places, each line names where it goes from (`fromLocationId`). `lineFrom` reads the line's own place, else the order's. |
| Split order            | An order that goes from more than one place: one stock-out note, one tax invoice and one parcel from each, under one order number.                         |
| Not assigned           | The order has no ships-from location and waits for a manager. Its pieces are kept at the default stock location meanwhile.                                 |
| Default stock location | The first active warehouse that ships online orders, by the day it was made; the "main warehouse" of the screens.                                          |

## Settings › Order routing

**Settings › Order routing** (`/setting/order-routing`) asks one question, "When an order comes in, who picks the shop it goes from?", with three answers. Reading it needs `setting.index`; **Save** needs `setting.edit`.

| When an order comes in          | **Decide automatically** (`auto`, the default) | **Decide automatically, but never split without a manager** (`auto_no_split`) | **A manager decides every order** (`manual`) |
| ------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------- |
| One place has every piece       | Goes from that place                           | Goes from that place                                                          | Waits for a manager                          |
| Two places are needed           | Two parcels, one from each                     | Waits for a manager                                                           | Waits for a manager                          |
| Three or more places are needed | Waits for a manager                            | Waits for a manager                                                           | Waits for a manager                          |

The setting is one document for the whole company (`orders.routing` in the site settings), saved together with its audit line (`settings.order_routing.update`). A save names the copy it read (`expectedUpdatedAt`) and is refused with `routing_changed` when someone else saved first; the screen then reads the settings again. A stored mode of `suggest` reads as `manual`.

The **Who may assign** card states the permission rule below. There is no fixed table of roles.

## How the place is worked out

`routeOrder` in `packages/core-domain/src/locations/order-routing.ts` is the one rule. It takes the order's stocked lines, each item's stock split by location, the shipping locations, the default stock location and the places near the buyer.

1. **Count.** Each shipping location is scored by how many of the order's pieces it holds free (`candidates`: `has` of `of`).
2. **Group.** Every line goes from one place as a whole. A set's pieces, and a free item with its product, travel together and go from one place.
3. **One place.** Each location is tried in order of preference. The first that can send every group is the plan.
4. **Two places.** When no single place can, pairs are tried, the place with more pieces first. The first pair that can send every group between them, using both, is the plan.
5. **More.** With three or more locations and no pair, the groups are filled across all of them, most pieces first. This is offered to a manager and never applied by itself.

The order of preference when several places can each send everything:

1. the default stock location;
2. a shipping location in the buyer's city;
3. one in the buyer's district, read from the PIN directory;
4. one in the buyer's State;
5. the one listed first.

The result has three parts.

| Part         | Meaning                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------- |
| `assign`     | Applied at once: one place, or two under `auto`. `null` leaves the order Not assigned.                        |
| `suggestion` | What a manager is offered: the plan with no limit on splitting. `null` when no set of places has every piece. |
| `candidates` | Every shipping location with its count, best first.                                                           |

An item no single place can send whole has no plan at all, so the order waits for a manager under every setting.

### A worked example

An order has three sarees, one of each of three items. Barasat warehouse holds two of the items free and Madhyamgram shop holds the third.

- Under **Decide automatically** the order is split: Barasat warehouse is the ships-from location (it sends more pieces), and each line names its own place: two lines Barasat warehouse, the third Madhyamgram shop. The order gets two stock-out notes, two tax invoices and two parcels, and delivery is charged once.
- Under either other setting the order is Not assigned. Its page shows "Not assigned. No one place has every piece. Suggested: two parcels, one from each place below." with **Confirm** and **Change**.

### When routing runs

| Moment                                          | What happens                                                                                                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The shop's Pay, and Place order on Create order | `OrderStock.route` applies the plan inside the transaction that saves the order, before any piece is kept. Each piece is then kept at the place it goes from, and only while that place itself holds it free.     |
| The cart on Create order                        | `POST /admin/orders/cart/places` returns the plan the cart would get at this moment and changes no cart or order. It has no delivery address, so "near the buyer" cannot count; Place order makes the plan again. |
| The Ships from card                             | The card works the plan out again for the order as it stands, counting the order's own kept pieces as free for itself.                                                                                            |

Every plan is made on stock that has a place. Pieces entered before the business had a warehouse have none, so whatever reads the split by location first puts them at the default stock location. The very first order after the first warehouse is made is therefore planned like any other, on every API copy, and stays Not assigned only when no location can send it whole.

The check and the hold are one update of the stock rows, so two orders that want a place's last piece at the same moment end with one. The plan reads what is free inside that same transaction, so when a sale lands between the plan and the hold, the step runs again on the new figures and the order goes from another place that still has its pieces, or is refused when none has. A shop order is held to two more rules:

- Every piece must also be the website's to sell: free at the shipping locations, all together ([Stock for the website](./purchases-and-stock.md#stock-for-the-website)). A piece a store keeps for its counter is never sold online. This is the check for an order that is Not assigned, which has no place of its own to check yet; a staff order that is Not assigned gets it too.
- Pieces let go when the 15 minutes to pay ended are kept again by `OrderStock.keepAgain`, when the shopper presses Pay again or a payment lands late. The order stays at its place while that place still has its pieces. When it has run out, the order is routed again, so a payment is not refunded for want of a piece another shipping location has.

Each place an order goes from is also checked against the GST composition scheme: a location whose registration pays composition tax cannot sell outside its State, so checkout and Place order are refused with `delivery_outside_state` before anything is kept.

## The Ships from card

The order page shows **Ships from** above the stock-out notes. It reads `GET /admin/orders/:id/ships-from` (`order.index`).

- A table of the order's stocked items with the free pieces at each shipping location the reader works at, and where each item goes from.
- On a split order: "Two places. No one place has every piece, so this order was split by itself: two parcels, two tax invoices, one order number." An order split by hand says how many places it goes from.
- On an order that waits: "Not assigned." with the suggestion, and **Confirm** to apply it.
- **Change** opens **Assign location**.

The card stays read-only once the order is Shipped, Out for delivery, Delivered, Not delivered or Cancelled.

### Assign location

**Assign location** (`POST /admin/orders/:id/ships-from`) offers four choices.

| Choice                                                           | Sent as                                 | Result                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One location ("Barasat warehouse: has 2 of 3 pieces")            | `locationId`                            | The whole order goes from it.                                                                                                                                                                                   |
| **Split into two parcels from two locations**                    | `lines`: a place for every stocked line | Each line goes from its own place. The place with the most lines becomes the ships-from location.                                                                                                               |
| **Ship from one location after a transfer of the missing piece** | `locationId` with `afterTransfer: true` | The place with the most pieces keeps the order, and one transfer request per sending place asks for the rest, named for the order ("Order ST-2612-482190"). The order then goes as one parcel with one invoice. |
| **Not assigned (hand back to a manager)**                        | `locationId: null`                      | The order waits again.                                                                                                                                                                                          |

In one transaction the kept pieces are released where they were kept and kept again where each line goes, the order is saved over the revision the screen read, a **History** entry records who assigned it and from where to where, and the audit log gets an `order.ships_from` row. The transfer requests of "after a transfer" are made in the same transaction: when one is refused, the order stays where it was. A choice that changes nothing saves nothing.

### Who may assign

Choosing or changing where an order goes from needs **Edit orders** (`order.edit`). The person must work at every place the order goes from before the change and every place it would go from after it; an Administrator can use any place. "After a transfer" also needs `transfer.create`.

### Refusals

| Code                          | Status | Meaning                                                                                                                                                          |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ships_from_closed`           | 400    | The order has shipped or been cancelled; where it ships from cannot change.                                                                                      |
| `ships_from_line_missing`     | 400    | A split names no place for one of the stocked lines.                                                                                                             |
| `location_out_of_scope`       | 403    | One of the places, before or after, is not a location the person works at.                                                                                       |
| `location_cannot_ship`        | 400    | A place chosen is switched off or holds no stock.                                                                                                                |
| `ships_from_line_invoiced`    | 409    | A line already on a tax invoice, or left out whole on its stock-out note, would move. It stays where it is. `params.sku` names it.                               |
| `transfer_not_allowed`        | 403    | "After a transfer" without `transfer.create`.                                                                                                                    |
| `after_transfer_not_possible` | 400    | The place already has everything, a missing piece is free nowhere, or the plan has changed since the card was read.                                              |
| `order_changed`               | 409    | Someone else saved the order first. The screen reads it again and starts from what it says; when it can't be read, the pop-up says so and keeps what was picked. |
| `routing_changed`             | 409    | Someone else saved the routing settings first.                                                                                                                   |

## Stock on Create order

An order made on Create order is an online order: its product cards count the free stock at every shipping location, as the website does, whichever location the header pill is on.

- A card reads "31 online · ships from Barasat warehouse". Hovering it, right-clicking it, or a long press on a tablet or phone, shows where the stock is: the shipping locations with their free pieces, then stores that hold stock and do not ship online ("doesn't ship online: Request to move it first").
- A card no shipping location can send, while a store that does not ship online holds a free piece, reads "None in places that ship".
- Under such a store the panel shows **Request it for Barasat warehouse** to someone with `transfer.create`. It opens Transfers › Request stock for that item, from that store, for the named location. The location (`requestFor` on `GET /admin/orders/cards/:productId/stock`) is a shipping location the reader works at, the default stock location first, then the others by name. A reader who works at no shipping location gets no link.
- **Stock in every location…** on the right-click menu opens a read-only table of each item's free, held and in-order pieces at every location, and marks the row requests come to.
- When no location has a free piece the panel says "No store has it in stock now.", then the pieces still to come on purchase orders sent to suppliers, and, for someone with `purchase_order.create`, a link to Purchases › New purchase order.
- The cart shows "Goes from Barasat warehouse" under each line, and "Goes from two places. Two parcels and two tax invoices. Delivery is charged once." above **Proceed to Checkout** when the plan uses two. When the order would wait for a manager, no place is shown.

The rest of the screen is in [Create order](./create-order.md).

## Where orders that wait are found

A paid order with no ships-from location is on the **Worklist**, Orders tab, for people with `order.edit`: "Order ST-… waits for a manager: no one shop has every piece" or "… a manager decides every order". The eye opens the order. See [Worklist](./worklist.md).

## API

| Method and path                            | Permission      | Place mark             | Behaviour                                                                                                                                |
| ------------------------------------------ | --------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/settings/order-routing`        | `setting.index` | Not place-bound        | The routing setting, with its defaults.                                                                                                  |
| `PUT /admin/settings/order-routing`        | `setting.edit`  | Not place-bound        | Save the mode over the copy read.                                                                                                        |
| `GET /admin/orders/:id/ships-from`         | `order.index`   | Order, `see`           | `ShipsFromView`: the current place, each line's free pieces by location, the candidates, the suggestion and the "after a transfer" plan. |
| `POST /admin/orders/:id/ships-from`        | `order.edit`    | Order, `act`           | Assign or change where the order goes from.                                                                                              |
| `POST /admin/orders/cart/places`           | `order.create`  | Not place-bound        | Where each line of a Create order cart would go from. Writes nothing.                                                                    |
| `GET /admin/orders/cards/:productId/stock` | `order.create`  | Named, `act`, optional | A card's stock in every location, with `requestFor`.                                                                                     |

## Extending it

- **A new rule of preference** goes in `routeOrder`'s `rank`, with its input added to `RoutingInput` and filled by `OrderStock.plan`. The rule stays pure: it reads no database.
- **A new setting** is a field of `OrderRoutingSettings` with a default, so a stored copy without it still reads.
- **A new caller** asks `OrderStock.route` inside the transaction that saves its order, then keeps the pieces with `reserve`, asking for `guardLocation` (free at each line's own place) and, for a shop order, `guardWebsite` (the website's to sell).

## Limitations

- Routing applies at most two places by itself. Three or more always wait for a manager.
- A line is never split between places: an item no single place holds in full leaves the order Not assigned.
- The cart's plan is made without a delivery address, so the place an order gets may differ from the one the cart showed when several places each hold every piece.
