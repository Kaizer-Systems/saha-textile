---
title: Cart, sign-in return and offline behaviour
wide: true
description: Guest and customer carts, the merge at sign-in, the return to the page a guard stopped, the Notify me request kept across sign-in, cart lifetimes, and the cart page without a connection.
status: scaffolded
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/app/core/state/cart
    - apps/api/src/cart
    - apps/api/src/auth/storefront-auth.controller.ts
    - apps/storefront/src/app/core/guards/auth.guard.ts
    - apps/storefront/src/app/core/state/wishlist/wishlist.store.ts
    - apps/storefront/src/app/core/catalog/notify-intent.ts
    - apps/storefront/src/app/core/catalog/kept-stock-alerts.ts
    - apps/storefront/src/app/features/auth/login/login.ts
    - packages/contracts/src/cart.ts
    - docs/engineering-live-context/codex-auth-architecture-db-and-request-plan.mdx
---

# Cart, sign-in return and offline behaviour

A cart belongs to a guest or to a signed-in customer. This page covers how each is held and priced, how a guest cart joins an account at sign-in, which ways of signing in return a visitor to the page they were on, the one action that is kept and finished after sign-in (Notify me), and what the cart page does without a connection.

The server cart is authoritative. The API holds it with guest or user ownership and prices every line from the live catalogue on each read. The storefront writes it through `/cart/current`. Classic NgRx keeps a browser copy (`ngrx_cart` in `localStorage`: the lines, the total and whether the cart is a customer's) for drawing the page before the API answers. The shop empties a customer's copy when it learns that their session is over, also at a normal sign-out; a guest's copy stays (`leaveAccountBag$`).

Every answer from `/cart/current` is the whole priced cart, and it replaces the browser copy. So the storefront sends its calls one at a time, in the order they were asked, reads as much as changes (`cart.effects.ts`, `serverCart$`): a call waits until the one before it has answered. A read that began before a change can therefore never land after that change's answer and put the older cart back, and a second tap on a line's stepper counts on from the first tap's answer.

## Routes

| Route                                | What                                                               |
| ------------------------------------ | ------------------------------------------------------------------ |
| `GET /cart/current`                  | The shopper's cart, priced from the live catalogue.                |
| `POST /cart/current/lines`           | Adds a line, starting a cart when there is none.                   |
| `PATCH /cart/current/lines/:lineId`  | Changes a line's quantity or choices.                              |
| `DELETE /cart/current/lines/:lineId` | Removes a line.                                                    |
| `GET /cart/:id`                      | Reads a cart by id, for its owner, or for staff with `cart.index`. |

The cart is found from the session or the httpOnly `st_guest` cookie, never from an id the browser sends, so one shopper cannot name another's cart. Writes are rate-limited (`cart_write`, by IP). Guest add-to-cart needs no account.

Every change reads the cart in the transaction that saves it. Two changes at the same moment, from two tabs or two devices, both stay, and lines a placed order took out don't come back. An account opens one cart, whichever device adds the first line.

## Time and ownership model

| Record                 | Owner                                  | Lifetime                                            | Purpose                                     |
| ---------------------- | -------------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| Guest cart             | Opaque `st_guest` cookie               | 30 days; every change restarts the cookie's 30 days | Guest shopping continuity                   |
| User cart              | Signed-in customer                     | Kept until the order is placed, which consumes it   | Cross-device cart                           |
| Sign-in return address | The browser session                    | Until sign-in completes                             | Return to the page the guard stopped        |
| Guest wishlist         | `st_wishlist` cookie                   | Browser session; at most 50 product ids             | Hearts before sign-in                       |
| Notify me request      | `st_notify_intent` in `sessionStorage` | 30 minutes, or until the API answers it             | A guest's Notify me, finished after sign-in |

The guest cart stores only a hash of the cookie value (`guestToken`). After the token key is changed, the previous key is also accepted for 30 days; a cart found under it is stored again under the current key.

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

A change the API refuses leaves the cart as it was, and the notice says what to do about it, in the shopper's language: lower the number (`too_many_pieces`, with the most a line holds), choose the cut again (`below_shortest_cut`, with the shortest one), or open the product and choose a size, an option, the free item, the measurements or the set's pieces again. It names the product where the refusal does (`params.name`). The words are found by the code, in `apps/storefront/src/app/shared/util/shop-refusals.ts`; a failure with no reason keeps "Your cart could not be updated. Please try again."

A priced line names the running sale event that set its price (`sale`), and a set's piece the sale that lowered its share; the order line keeps that name when the order is placed. No sale, no name.

A line of a made-to-order product reads `madeToOrder` in the priced cart, from the product's own switch each time the cart is priced; checkout marks the order line with it.

## Proceed to checkout

Checkout is for signed-in shoppers. A guest who opens it meets the auth guard, which keeps the address they were on (`redirectUrl`) and sends them to sign in. A sign-in with a password or a one-time code returns to that address. Signing in with Google or Facebook opens Home and a new account opens `/account/dashboard`: the cart is merged all the same, and the shopper presses **Proceed to checkout** again. The address is kept in the page's memory, so a reload of the sign-in page forgets it and the sign-in then opens `/account/dashboard`.

At sign-in, sign-up, the social and OTP flows and each session refresh, the API adopts the guest cart (`mergeGuestCartForUser`) and then clears the `st_guest` cookie. The guest cart is claimed and its lines added in one step in the store, so two tabs or two API copies doing it at once add its lines once:

- Without a user cart, the guest cart becomes the user's.
- With a user cart, lines merge and the guest cart is deleted. Lines are the same when product, variant, add-ons, set picks and free items match; their quantities are summed. A gift card line never merges with another.
- A merged line that does not fit the stock stays in the cart and reads as `limited`.
- A guest cart that is missing, already adopted or bound to another user is ignored without saying which, and the cookie is cleared.
- A failed merge is logged and never fails the sign-in. The browser keeps its `st_guest` cookie, but at most as long as the session's own cookies, and the next read of the cart or session refresh merges the cart.
- Signing out merges a cart that is still waiting before the session ends, and clears the cookie whether or not that worked, so the next person on that browser never gets it, or the recipient of a gift card in it. Ending this browser's own session from the account page and setting a new password from a link do the same. A guest who was not signed in keeps their cart.
- A session that ended elsewhere (from another device, by a password reset, by staff closing the account, or because it ran out) merges nothing. The refused refresh clears the `st_guest` cookie with the session's own, and a sign-in on that browser before it takes the cart only for the same customer. A refresh that fails because the database or Redis did not answer clears nothing.

The cart routes are public, so a guest can shop, and they carry `@BindsToPerson()`: a request whose access cookie has lapsed while the browser still holds a refresh cookie is answered `session_expired`, the browser refreshes the session and sends it again, and the line goes to the account's cart. A browser whose session has ended gets the same answer; its refresh is refused, the cookies are cleared, and the shop asks once more as a new guest. See [Security, sessions, and authorization](/backend/security-and-identity#refresh-rotation).

The same cart is read again at checkout, where the API prices and validates every line again. See [Checkout](/business-flows/checkout).

Pieces the shopper's own unpaid orders keep count as in stock in their bag, whether or not they change it, so going back from the payment page doesn't mark their own piece as sold ([The pieces the shopper already holds](./checkout.md#the-pieces-the-shopper-already-holds)). A guest's bag has no such order and reads the stock as it is.

## Account-bound actions

| Action              | Guest behaviour                                                                                              | After sign-in                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Wishlist            | Saved in the `st_wishlist` session cookie                                                                    | The guest list merges into the account and the cookie is cleared      |
| Proceed to checkout | The guard asks for sign-in                                                                                   | The cart is merged; a password or a one-time code returns to checkout |
| Notify me           | The product and variant are kept in `sessionStorage` (`st_notify_intent`) and the shopper is sent to sign in | The shop sends the request by itself and says that it is saved        |

### Notify me across sign-in

**Notify me** on a product that is out of stock needs an account. For a guest, the product page keeps the product's slug and the chosen variant's SKU in `sessionStorage` under `st_notify_intent` (`core/catalog/notify-intent.ts`) and opens the sign-in page. Requests for several products are kept beside each other.

`KeptStockAlerts` (`core/catalog/kept-stock-alerts.ts`) runs on every page. It sends what is kept to `POST /catalog/products/:slug/stock-alerts` on the first page after a sign-in, whichever way the shopper signed in: password, one-time code, Google, Facebook or sign-up.

| The API's answer                                 | What happens to the request                          | What the shopper reads                          |
| ------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------- |
| Saved                                            | Removed                                              | "We will email you when this is back in stock." |
| Refused, for example because the product is gone | Removed                                              | The reason                                      |
| None, or an outage                               | Kept, and sent again at the next page                | That something went wrong, once per page load   |
| The session has ended                            | Kept, and sent when the same customer signs in again | Nothing                                         |

A request is sent for one account only: one that went unanswered for a customer is removed when somebody else signs in. The API keeps one row for each customer and variant, so a request sent twice is saved once. A request older than 30 minutes is removed. It lives in the tab's session storage, so it does not survive closing the tab, and a link from an email opened in another tab doesn't find it.

## Without a connection

The cart page follows the browser's connection (`OnlineStatus`). Offline, it draws the browser copy under a notice ("You are offline. This is your saved cart. You can change it when you are back online.") and takes no changes: the lines are inert. When the connection returns, the page reads the cart from the API again, so the server's lines, prices and notices replace the copy.

## Limitations

- Save-for-later does not exist.
- Notify me is the only guest action finished after sign-in. Any other account-bound action the shopper takes again, on the page a password or a one-time code returns them to ([Proceed to checkout](#proceed-to-checkout)).
- Cart changes are not queued offline; a change needs a connection.
- Merged quantities are not capped at available stock; a line over stock reads `limited`.

## Debugging checkpoints

- Compare the browser line signature with the API cart line.
- Check guest and user ownership, and session state.
- Look at the line-level notices before investigating checkout.
- Never resolve a mismatch by trusting browser totals or dropping a line silently.
