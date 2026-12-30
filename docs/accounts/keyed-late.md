---
title: Keyed late
description: Accounts › Keyed late, the entries keyed more days after they happened than the levels in Settings › Date rules and the parcels that left before their invoice, what Seen does, when a line leaves the list by itself, and where each line is written.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-26'
search_keywords: keyed late backdated entries typed late days late accountant look at seen levels shipped before invoice parcel left undone audit log menu number export
source_of_truth:
    - packages/contracts/src/keyed-late.ts
    - packages/core-domain/src/date-rules/keyed-late.ts
    - packages/core-domain/src/ports/keyed-late.repository.ts
    - packages/adapters-db-mongo/src/repositories/keyed-late.repository.ts
    - apps/api/src/date-rules/date-stamp.ts
    - apps/api/src/ledger/keyed-late.ts
    - apps/admin/src/app/core/accounts/keyed-late.gateway.ts
    - apps/admin/src/app/features/accounts/keyed-late-page.ts
---

# Keyed late

**Accounts › Keyed late** (`/accounts/keyed-late`) lists the entries that were keyed more days after they happened than the levels in [Settings › Date rules](../admin/date-rules.md) allow for. The accountant looks at each once and presses **Seen**. Nothing on the page is refused, and nothing about an entry is changed there.

## What is listed

| Chip                      | Its level starts at | Entries                                                                                                                                                                                                                             |
| ------------------------- | ------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shipped and delivered** |              2 days | A parcel's shipped day and its delivered day                                                                                                                                                                                        |
| **Money**                 |              7 days | Money received, also for a sale entered from a [paper leaf](./counter.md), and refunded; payments to suppliers, staff and the government; bank transfers and cash deposits; PayPal disputes and claims paid by a courier or carrier |
| **Stock**                 |              7 days | None: stock is adjusted, moved and counted on the day it is keyed, and goods bought are a supplier bill                                                                                                                             |
| **Supplier bills**        |             30 days | Purchase entries by the day the goods came, purchase returns settled, expense bills, credit notes received, provider fee invoices, self-invoices and petty expenses                                                                 |
| **Journals**              |              7 days | Vouchers typed by hand and their reversals, a business's set-off, and assets sold, scrapped or corrected                                                                                                                            |

- The levels are read each time the list is opened. A new level counts for what was keyed before it too.
- **A parcel that left before its tax invoice was made is always listed**, whatever the level, with the invoice, its day and the GST of the parcel's pieces on it.
- An entry is listed once: a document that posts in the books by its entry there, and what posts none (a parcel, a provider's fee invoice, a purchase return settled without a refund) by its own record.
- A purchase entry, its payment or a set-off saved while the company keeps no books has no entry in them, so it is in the audit trail only.

A line shows when the entry was keyed, the day it happened, the days between, the document with its number, whom it is for, the amount, the location, and who keyed it with their role. **In the books on** has a day only where the books couldn't take the true one ([Periods and locks](./periods-and-locks.md)). A reason given for the entry stands under it.

## Seen, and undone

- **To look at** holds the lines nobody has looked at, and each kind's chip counts and lists those of its kind. **Seen** holds the others, with who looked and when. **All** holds every line of the period.
- Several lines can be ticked and marked with one press. A line another person marked meanwhile keeps their mark, and a second press changes nothing.
- A line leaves **To look at** by itself once its entry is undone: reversed, or saved again on another day. It then says **Undone** under All. A new day that is late as well has a line of its own.
- The menu shows how many lines are still to look at, whenever they were keyed. The page opens on the last 30 days.

**Export** saves every line of the chip, period, location and search.

## Who sees it

| Method | Path                                 | Permission       |                                                                          |
| ------ | ------------------------------------ | ---------------- | ------------------------------------------------------------------------ |
| GET    | `/admin/accounts/keyed-late`         | `accounts.index` | The list: `from`, `to`, `chip`, `location`, `search`, `page`, `pageSize` |
| GET    | `/admin/accounts/keyed-late/waiting` | `accounts.index` | How many are still to look at                                            |
| POST   | `/admin/accounts/keyed-late/seen`    | `accounts.post`  | Marks at most 100 lines                                                  |

A person sees the lines of the locations they see ([the place guard](../backend/security-and-identity.md)). A record that has no location is listed for anyone who sees at least one. Seen marks only lines within the same locations.

## Where a line is written

`DateRulesService.check` answers with the day's stamp: the day, how many days late it was keyed and its kind (`late` of the field in `DATE_FIELDS`). The save writes it into its own audit row, in its own transaction, through `stamped()` (`apps/api/src/date-rules/date-stamp.ts`), together with `metadata.late`: the document, its number, the party, the amount, the location, the entry's id and the reason. These are kept as they were on the day of the entry. For a document that posts, that row is the ledger's own (`accounts.voucher.post`, `accounts.voucher.reverse`), so the posting is handed the stamp and the document's row carries none.

`MongoKeyedLateRepository` reads the list from those rows with one query, over an index that holds only rows with `metadata.late`. What became of the entry since comes from its voucher: the version that stands, whether it was reversed, and its day. A mark of **Seen** is one record in `keyedLateMarks`, whose id is the audit row's own, written with its audit row `accounts.keyed_late.seen` in one transaction.

A new late day is on the list once its field in `DATE_FIELDS` names its `late` level and its save hands the stamp on. Rows written before the list existed carry no `metadata.late` and are not guessed.
