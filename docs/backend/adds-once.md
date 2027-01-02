---
title: Saves that add something once
description: How Save pressed twice, or again after a lost answer, adds one record - the form's once-only key, the step that keeps it, and what a new route needs.
status: implemented
audience: [backend, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/once.ts
    - packages/http-transport/src/once-keys.ts
    - packages/http-transport/src/lost-answers.ts
    - packages/core-domain/src/ports/once-key.repository.ts
    - packages/adapters-db-mongo/src/models/once-key.model.ts
    - packages/adapters-db-mongo/src/repositories/once-key.repository.ts
    - apps/api/src/common/once/adds-once.decorator.ts
    - apps/api/src/common/once/adding-once.ts
    - apps/api/src/common/once/once.interceptor.ts
    - apps/api/src/common/once/once-kinds.ts
    - apps/api/src/common/once/still-there.ts
    - apps/admin/src/app/core/interceptors/once-key.interceptor.ts
    - apps/admin/src/app/core/interceptors/once-saves.ts
    - apps/admin/src/app/core/interceptors/lost-answer.interceptor.ts
    - apps/storefront/src/app/core/interceptors/once-key.interceptor.ts
    - apps/storefront/src/app/core/interceptors/lost-answer.interceptor.ts
    - apps/api/test/accuracy/saves-once.ts
    - scripts/check-adds-once.mjs
    - scripts/adds-once.json
    - apps/api/src/common/coded-refusal.ts
    - scripts/check-forms-carry-copy.mjs
    - scripts/forms-carry-copy.json
---

# Saves that add something once

Somebody presses Save twice, or presses it again because the answer got lost on a weak line. There must be one supplier,
one purchase order, one payment. Every form carries a once-only key, and the API keeps that key in the same database step
as the record it adds. The header is the IETF draft "The Idempotency-Key HTTP Header Field":
`Idempotency-Key: "3f0c…"`, a UUID in double quotes.

## What the person sees

| What happened                                   | Answer                             | On screen                                                                                                                    |
| ----------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Save pressed twice at once                      | The same as the first              | The usual "saved", one record                                                                                                |
| Pressed again after the answer got lost         | The same as the first, read afresh | The usual "saved", the same record                                                                                           |
| Something changed in between                    | 422 `once_saved_already`           | "This was saved the first time, as PO-0012, with what you had typed then. Nothing was added now. Open PO-0012 to change it." |
| Refused, corrected, pressed again               | An ordinary save                   | The usual "saved"                                                                                                            |
| The first try is still at work after 10 seconds | 409 `once_still_saving`            | "This is still being saved. Wait a moment, then press Save again."                                                           |
| Saved, and removed by somebody since            | 409 `once_saved_removed`           | "This was saved and has been removed since. Open the form again to add it anew."                                             |
| A page without a key (older than the API)       | 400 `once_key_missing`             | "This page is out of date, so nothing was saved. Reload it, then save again."                                                |

A record without a number is refused with `once_saved_already_unnumbered`, whose words name no number. A visitor who isn't
signed in is never told a number either.

## How it works

1. **The page makes the key.** `OnceKeyInterceptor` in the shop puts it on every POST, in the admin on every POST and PUT:
   there a few forms save a new record and a changed one to the same address with PUT. A form is the page until the person
   goes to another one, or a popup until it closes. The key stays the same until an answer "done"; a refusal or no answer
   keeps it. The same contents sent again within 3 seconds of "done" are still the same press.
2. **`OnceInterceptor` reads it.** For a route marked `@AddsOnce` it looks for a save that is done under this person, route
   and key. If there is one, it answers with the record as it is now, by the rights the person has now. If not, it lays the
   key ready.
3. **`addingOnce` keeps it.** The service adds inside one transaction that writes the key first, then the record, what the
   record also writes and its line in the edit log, then the new id and number on the key. All of it is saved, or none.
4. **The unique index decides** when two copies of the API save the same form at the same moment (`onceKeys`: person, route,
   key). The second one waits for the first and reads its record.

The key's row holds the person, the route, the key, a SHA-256 of the address and contents, the ids and numbers of what was
added, and the time. It holds no names, no amounts and no copy of the answer. An expiry index removes it after 7 days: the
key lives only in the open page, and the longest a form is left open is a holiday week.

## Adding a route that adds something

**1. Name the kind** in `once-kinds.ts` and mark the route. The function is the second answer: the record in the shape the
route answers with. A record that is gone must answer as not found (`stillThere`).

```ts
@Post()
@AddsOnce<PurchaseOrdersController>('purchaseOrder', (orders, { id }) => orders.get(id))
create(@Body(new ZodValidationPipe(PurchaseOrderWrite)) body: PurchaseOrderWrite) { … }
```

**2. Add inside `addingOnce`** in the service:

```ts
return addingOnce(
	this.transactions,
	'purchaseOrder',
	async (context) => {
		const number = await this.numbers.next('purchaseOrder', context);
		const order = await this.orders.save({ ...built, number }, context);
		await this.auditLog.append(line, context);
		return order;
	},
	(order) => order,
);
```

- The last function names what was added: its `id`, and the `number` the person is told to look for (a purchase order's
  number, a structure's name). Leave the number out where the record has none.
- Everything the record needs is written in this one step. What the step decides on is read in it, one read after another
  ([Transactions](../database/transactions-and-generation.md)).
- Nothing outside the database is called in it. A message, an upload or a payment keeps its own claim and comes before or
  after the step. The second answer sends nothing again.
- A file that is kept before the step is named after the record, whose id then ends in `onceId(kind)`: the same save gets the
  same id each time it is tried, so a second press writes the same file again and leaves none that no record knows (a saved
  signature).
- A button that only sends a message adds the message: its row on the waiting list, with what the record keeps of it
  ([Messages that follow a change](./notifications.md#messages-that-follow-a-change)). Its second answer finishes the
  sending under the same send key, so a press whose first try stopped halfway still sends its one message.
- A save that is taken back in the same request takes its key off too, in the step that takes it back (`forgetOnce`): a
  purchase order whose mailbox refused its email is a draft again, and the same form can send it once the address is right.
- One request has one `addingOnce` of its kind. Two separate ones fail with an error that says to put both in one.

**3. Say more only where the route needs it:**

| Need                                                 | Say                                                        | Example                                          |
| ---------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------ |
| Some saves of the route write over what is there     | `{ when: (body) => … }`: true for the ones that add        | A bank matching rule that carries its id         |
| The page puts a new value in the body at every press | `{ apart: ['reservationId'] }`                             | The hold on storage a .zip gets                  |
| An answer can say that nothing was added             | `{ nothing: (answer) => … }`                               | None of the products picked can join a sale      |
| One request adds many, each for itself               | `@AddsEachOnce(kind)` and `addingEachOnce(…, { name }, …)` | Copies of twenty products, a cycle of increments |

Each of several records has a name of its own: `{ name: product.id }`. Where the page can change a row between two tries,
give its contents too, `{ name: employeeId, contents: row }`: a row that was saved with something else in it is refused on
its own, and the others go on. A save whose own checks would refuse it the second time (a pay change must start after the
last one) hands those checks over as the last argument, `prepare`; they run only while the record isn't there yet.

**4. Look at the body.** What the page makes up itself (an id, a time) belongs to the opening of the form, not to the
press. A body that differs at each press is refused as changed.

**5. Give it a case in `savesOnce`** (`apps/api/test/once-*-replica-set.test.ts`). It sends each form to two copies of the
API at the same moment, again after a lost answer, changed, without a key, and corrected after a refusal, and compares every
document of the database.

## What a page says

A form that sends one save says nothing. `core/interceptors/once-saves.ts` has the words for the others:

| The page                                                               | Word                            |
| ---------------------------------------------------------------------- | ------------------------------- |
| sends several saves to one address (a request to each of three stores) | `eachOnce(items, nameOf, save)` |
| goes on with other saves after it (a new product, then its whole form) | `onceStep()`                    |
| stays open over many different saves (the folders of an upload)        | `onceFor(name)`                 |

- An item is named by what stays the same while the form is open (the store's id), never by its place in the list.
- **A trial run at the same address needs a name of its own** (`onceFor('look')`). Its answer "done" would otherwise end the
  key of a save whose answer got lost.

## When no answer comes

The browser's own words for it ("Failed to fetch") help nobody. `LostAnswerInterceptor`, close to the API in both apps, puts
a code beside the error, and the page says that code's sentence. What was typed stays, and the button comes back.

| The call                                                                        | Code                      | The admin says                                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Its route is marked `@AddsOnce`                                                 | `no_answer_once`          | "No answer came. Press Save again: nothing is added twice."                                                           |
| It writes over a record                                                         | `no_answer_save`          | "No answer came. What you typed is still here. Press Save again."                                                     |
| It reads, or nothing was typed: a list, a question, a switch that goes back     | `no_answer_again`         | "No answer came. Try again."                                                                                          |
| Pressed again it sends a second message                                         | `no_answer_sent`          | "No answer came, so it may have been sent. Look in your mail before you send it again."                               |
| It got no answer, was pressed again, and is refused because the record is newer | `changed_after_no_answer` | "This has changed since you opened it, perhaps by your own save that got no answer. Reload to see what is saved now." |

The shop's buttons have names of their own, so its sentences end in "Try again" instead of "Press Save again".

- **No answer** is status 0, a time-out, and a 502, 503, 504 or 520 to 530 without our own envelope: the page of a proxy. A
  call that the page ended, or that ended because the person left the site, gets no code and nothing is said.
- **The error stays as it came**, with its status. Code that waits for the connection or asks again still sees 0. A page
  reads the code with `lostCodeOf(error)`; the shared readers (`apiIssues`, `saidRefusal`, `ErrorService`) already do.
- **Only saves that name their copy are remembered**, by method and address, never by what was typed. The memory belongs to
  one tab and ends with the next answer from that address, or when another page opens.
- **`CALL_ROUTES`** in each app lists the routes by what pressing again does. It is written from the API's marks and from
  `noAnswer` in `scripts/adds-once.json`: the reasons and routes that keep nothing typed, and the buttons that send again.
  A new route that belongs there is named there, then `--write` writes both lists.

## A route that needs no key

`pnpm check:adds-once` (in `pnpm lint`) reads every POST, PUT and PATCH route. Each is marked, or stands in
`scripts/adds-once.json` with its reason: it only answers a question, it writes over the record it names, a unique code
allows one, or what it books has a key of its own that is kept for good. The reason comes from reading the code, never from
the route's name. The check fails on:

- a route with neither a mark nor a reason, or with both;
- a route set aside for later: there is no such list;
- a line for a route that is gone;
- a mark whose kind no service adds, and a kind added that no route is marked with;
- a marked route that no test saves twice;
- an app's `CALL_ROUTES` that says something else than the marks and the register;
- a page that names a save without `once-saves.ts`.

```sh
pnpm check:adds-once                       # exits 1 on any of these
node scripts/check-adds-once.mjs --list    # every route that writes, with its mark or its reason
node scripts/check-adds-once.mjs --write   # writes both apps' lists of what pressing again does
```

A script, seed or test that posts to a marked route sends a key too. The header passes CORS for both apps and is never
written to a log.

## A save that writes over a record

It adds nothing, so it needs no key. It has another danger: two people open the same record, and the second save writes its
whole form over the first one's. A permission that was taken away comes back, and nobody is told. So the form names the copy
it was made from, and the API refuses an older one:

1. **The contract asks for the copy**: `expectedUpdatedAt`, the record's `updatedAt` as the form read it, or null when
   nobody has saved one yet. It can't be left out. A record that counts its saves sends its `revision` or `version` instead.
   A list put in another order sends `expectedIds`: its rows as they stood before one was moved. A photo's words and web
   file name send `asRead`, the words as the form read them: the photo's `updatedAt` also moves while its sizes are made.
   So do a mailbox's vacation reply and signature: Gmail keeps them and doesn't say when they were changed.
2. **The service compares it in its step**, with the record as that step reads it:
   `refuseOlderCopy(write.expectedUpdatedAt, stored.updatedAt)`, or `refuseOlderOrder` for a list's order and
   `refuseOlderText` for words. Of two saves at the same moment, the second reads what the
   first one wrote. It answers 409 `stale_revision` and says nothing of what the record holds.
3. **The form remembers what it was filled from.** A newer copy that arrives fills it again only while nothing was changed.
   After that what was typed stays, and the save is refused with "Someone else saved this first. Reload to see their
   changes." (`saidRefusal`, the same on every page).
4. **A replica-set test has two people open the record**: the first saves, the second is refused, and what the first one
   saved stands.

A save that sends one switch or one choice needs none of it: nothing older goes back with it.

`pnpm check:forms-carry-copy` (in `pnpm lint`) reads every admin route that writes over a record. One that names no
copy, or may leave it out, stands in `scripts/forms-carry-copy.json` with its reason, or under `toDo` while its form
still has to follow.

```sh
node scripts/check-forms-carry-copy.mjs --list    # every such route, with the field or the reason
```
