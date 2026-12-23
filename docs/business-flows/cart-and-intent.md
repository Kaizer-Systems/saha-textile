---
title: Cart, Pending Intent, and Offline Reconciliation
wide: true
description: Guest cart, authenticated cart, pending-action replay, merge, expiry, and reconnect behavior.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - apps/storefront/src/app/core/state/cart
    - apps/api/src/cart
    - apps/api/src/auth/storefront-auth.controller.ts
    - apps/storefront/src/app/core/guards/auth.guard.ts
    - apps/storefront/src/app/core/state/wishlist/wishlist.store.ts
    - packages/contracts/src/cart.ts
    - docs/engineering-live-context/codex-auth-architecture-db-and-request-plan.mdx
---

# Cart, pending intent, and offline reconciliation

This page describes how carts work for guests and signed-in customers, how a guest cart joins an account at sign-in, and how a visitor who must sign in returns to the page they were on. The pending-intent store and offline behaviour are in [Planned](#planned).

The server cart is authoritative. The API holds it with guest or user ownership and prices every line from the live catalogue on each read. The storefront writes it through `/cart/current`. Classic NgRx keeps a browser copy (`ngrx_cart` in `localStorage`: the lines and the total) for drawing the page before the API answers.

## Routes

| Route                                | What                                                               |
| ------------------------------------ | ------------------------------------------------------------------ |
| `GET /cart/current`                  | The shopper's cart, priced from the live catalogue.                |
| `POST /cart/current/lines`           | Adds a line, starting a cart when there is none.                   |
| `PATCH /cart/current/lines/:lineId`  | Changes a line's quantity or choices.                              |
| `DELETE /cart/current/lines/:lineId` | Removes a line.                                                    |
| `GET /cart/:id`                      | Reads a cart by id, for its owner, or for staff with `cart.index`. |

The cart is found from the session or the httpOnly `st_guest` cookie, never from an id the browser sends, so one shopper cannot name another's cart. Writes are rate-limited (`cart_write`, by IP). Guest add-to-cart needs no account.

## Time and ownership model

| Record                 | Owner                    | Lifetime                                            | Purpose                              |
| ---------------------- | ------------------------ | --------------------------------------------------- | ------------------------------------ |
| Guest cart             | Opaque `st_guest` cookie | 30 days; every change restarts the cookie's 30 days | Guest shopping continuity            |
| User cart              | Signed-in customer       | Kept until the order is placed, which consumes it   | Cross-device cart                    |
| Sign-in return address | The browser session      | Until sign-in completes                             | Return to the page the guard stopped |
| Guest wishlist         | `st_wishlist` cookie     | Browser session; at most 50 product ids             | Hearts before sign-in                |

The guest cart stores only a hash of the cookie value (`guestToken`). After a planned key change, the previous key is also accepted for 30 days.

## Add-to-cart journey

```mermaid
sequenceDiagram
    actor Shopper
    participant UI as Storefront / NgRx
    participant API as Cart API
    participant Domain as Cart use case
    participant DB as Server cart

    Shopper->>UI: Add configured line
    UI->>UI: Immediate interaction state
    UI->>API: Add validated line signature
    API->>Domain: Validate product, variant, options, stock
    Domain->>DB: Create/update guest or user cart
    DB-->>UI: Authoritative cart + line notices
    UI->>UI: Replace/reconcile local state
```

Add-to-cart never requires sign-in. Checkout does.

A line holds at most 99 pieces. For fabric sold by the metre the quantity is whole tenths of a metre (up to 999.9 m); the API refuses a length below the product's shortest cut (`below_shortest_cut`), and the cart's steppers and boxes show the length with its unit ("2.5 m"). See [Cart-line signature](/business-flows/discovery-and-product-configuration#cart-line-signature) for how metre lines are priced.

A set (bundle) is a line whose chosen pieces, free items and extras show beneath it; core prices them together, and they fold away on phones. Two sets with different picks are two lines.

A gift card is a line of its own every time, one card a line, because each card goes to its own person. The API checks and prices it by the gift card rules (the sale is on, the design is live, the amount is in whole hundreds within the range), refuses an incomplete choice with `gift_card_line_invalid` and a quantity other than one with `gift_card_one_per_line`, and shows the line as `unavailable` once its design or the sale stops. A gift card line is changed by removing it and choosing again on the gift card page. See [Gift cards](/business-flows/gift-cards).

A line of a made-to-order product reads `madeToOrder` in the priced cart, from the product's own switch each time the cart is priced; checkout marks the order line with it.

## Proceed to checkout

Checkout is for signed-in shoppers. A guest who opens it meets the auth guard, which keeps the address they were on (`redirectUrl`) and sends them to sign in; after sign-in or sign-up the shopper returns to that address.

At sign-in, sign-up and the social and OTP flows, the API adopts the guest cart (`mergeGuestCartForUser`) and clears the `st_guest` cookie:

- Without a user cart, the guest cart becomes the user's.
- With a user cart, lines merge and the guest cart is deleted. Lines are the same when product, variant, add-ons, set picks and free items match; their quantities are summed. A gift card line never merges with another.
- A merged line that does not fit the stock stays in the cart and reads as `limited`.
- A guest cart that is missing, already adopted or bound to another user is ignored without saying which.
- A failed merge is logged and never fails the sign-in.

The same cart is read again at checkout, where the API prices and validates every line again. See [Checkout](/business-flows/checkout).

## Account-bound actions

| Action              | Guest behaviour                           | After sign-in                                                    |
| ------------------- | ----------------------------------------- | ---------------------------------------------------------------- |
| Wishlist            | Saved in the `st_wishlist` session cookie | The guest list merges into the account and the cookie is cleared |
| Proceed to checkout | The guard asks for sign-in                | The shopper returns to checkout with the merged cart             |

## Planned

Neither of these is built.

**Pending intent.** One account-bound action (a review, a Notify me request, save for later) recorded in a guest session for at most 30 minutes, the latest replacing the earlier, and replayed once after authentication: authenticate, merge the cart, revalidate the intent, replay once, clear it.

**Offline reconciliation.** Offline catalogue and cart support with a browser queue. The reconnect flow is:

1. Determine whether the session is valid.
2. Sync queued changes to the guest or user cart.
3. Check product and variant lifecycle.
4. If active, check stock.
5. Recalculate pricing and other authoritative facts.
6. Replace local state with server values and show line-level notices.

Auth tokens, payment data, account or order personal data, admin responses and secrets are never cached in the offline queue.

## Limitations

- Save-for-later does not exist.
- Offline support is not in the build.
- Merged quantities are not capped at available stock; a line over stock reads `limited`.

## Debugging checkpoints

- Compare the browser line signature with the API cart line.
- Check guest and user ownership, and session state.
- Look at the line-level notices before investigating checkout.
- Never resolve a mismatch by trusting browser totals or dropping a line silently.
