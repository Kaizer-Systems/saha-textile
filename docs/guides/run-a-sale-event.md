---
title: Run a sale event
description: Set up a sale with its dates, discounts, popup and customer message, check every sale price, publish it, watch it run, change or end it early, and read its results - with the differences for a launch.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: sale event launch new sale discount percent off rupees off fixed sale price category rule exception held back sets bundles countdown top bar popup pictures preview message offers email SMS send me a test review publish unpublish end now cancel event results units sold revenue discount given India time
source_of_truth:
    - apps/admin/src/app/features/event
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/events/admin-events.controller.ts
    - apps/api/src/events/events-admin.service.ts
    - apps/api/src/events/event-clock.ts
    - apps/api/src/events/event-message.job.ts
    - apps/api/src/events/event-messenger.ts
    - packages/core-domain/src/events
    - packages/contracts/src/shop-event.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Run a sale event

A sale gives chosen products a lower price from a start time to an end time. You set it up as a draft, check the prices it will show, and publish it. From then on the software runs it without anyone in the admin: the shop counts down, the sale prices appear at the start time to the second, and the normal prices come back at the end.

Sale prices are laid over the products while the sale runs. A product's own price is never changed, so nothing needs putting back afterwards.

This guide is for the person who plans promotions and for the person who publishes them. A **launch**, the other kind of event, puts draft products live at a start time; [A launch instead of a sale](#a-launch-instead-of-a-sale) covers what differs.

## Who does this and what they need

Building an event and publishing it are separate permissions, so a draft can be prepared by one person and released by another.

| To do this                                  | Permission on the Roles screen               | Code            | Starting roles that hold it          |
| ------------------------------------------- | -------------------------------------------- | --------------- | ------------------------------------ |
| Open **Events › All Events**                | Coupons and events › See launches and sales  | `event.index`   | Store manager, Content and marketing |
| Make a new sale or launch                   | Coupons and events › Make launches and sales | `event.create`  | Store manager, Content and marketing |
| Edit an event, send yourself a test message | Coupons and events › Edit them               | `event.edit`    | Store manager, Content and marketing |
| **Publish** and **Unpublish**               | Coupons and events › Publish to the shop     | `event.publish` | Administrator only                   |
| **End now** and **Cancel event**            | Coupons and events › Cancel or end now       | `event.cancel`  | Store manager                        |
| Delete a draft                              | Coupons and events › Delete drafts           | `event.destroy` | Store manager                        |

Before you begin, have these ready:

- the start and end, as India time;
- the categories, tags and products in the sale, and the discount for each;
- the sale's line for the shop and the message to customers, in every language the shop shows;
- up to five portrait pictures for the popup, if it should have any, uploaded to **Media**.

## How a sale moves

| Status        | Meaning                                                                         | What you can do                                                            |
| ------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Draft**     | Being built. Shoppers see nothing.                                              | Change anything, delete it, publish it.                                    |
| **Scheduled** | Published. The shop shows the countdown, and the message goes out.              | Edit (every change must still pass the publish checks), unpublish, cancel. |
| **Running**   | The start time has passed. Sale prices show.                                    | Move the end, change the rules, end it now, cancel it.                     |
| **Ended**     | The end time came, or someone pressed **End now**. Read only, with its results. | Read the results.                                                          |
| **Cancelled** | Stopped for good. Read only.                                                    | Nothing.                                                                   |

## Step 1: make the sale

1. Open **Events › New Sale**.
2. On the **General** tab, type the **Name**. Only the admin sees it, for example "Durga Puja Sale 2027".
3. Type the **Shop title**: the line the shop's top bar, the phone strip and the popup show. Use the Language switch at the top of the form to write it in each language. While you write another language, the English text shows under the field as a guide.
4. Set **Dates**: press the box, then the sale's first day and its last day in the calendar. Pick the times from the two lists, **Starts at** and **Ends at**; nothing here can be typed. All of it is India time, whatever the computer's clock is set to. An end at 11:59 pm runs to midnight. The end comes after the start, and both lie within the **Planning horizon** of **Settings › Date rules**. To move a sale, press the box again and pick both days anew.
5. Under **Link to**, choose where the top bar line, the popup button and the message lead: **A category**, **A product**, **A shop page**, or **Type a shop address**.
6. Switch **Show countdown in top bar** on to show the time left in the shop's top bar.
7. Press **Save event**. The event is saved as a **Draft**.

## Step 2: set the discounts

Open the **Discounts** tab.

1. Under **Categories**, pick each category in the sale. Under **Tags**, pick a tag to take every product that has it, also one that gets it while the sale runs. Under **Products**, pick single products. Each one becomes a row in the table.
2. On each row choose the **Rule** and type the **Value**:

    | Rule                 | Value        | Sale price                                                           |
    | -------------------- | ------------ | -------------------------------------------------------------------- |
    | **% off**            | A percentage | The normal price less that percentage, rounded down to a whole rupee |
    | **₹ off**            | Whole rupees | The normal price less that amount                                    |
    | **Fixed sale price** | A price      | That price. A product with several prices takes a price per colour.  |

3. A category's rule reaches every product in it and in the categories under it. A tag's rule reaches every product with the tag. To treat one product differently, press **Exceptions** on the category's or tag's row. In the window, set that product's **Rule** to its own **% off**, **₹ off** or **Fixed sale price**, or switch **In sale** off to hold it back. Press **Save**.
4. **Sets (bundles)** decides whether the sale reaches sets at all. Off: sets keep their own price, whatever category they sit in or tag they have. On: a set the sale reaches takes the sale's rule on its set price.
5. Press **Save event**.

When several rules could apply to one product, the software uses them in this order: a product's own row, then an exception, then the category or tag rule. A product held back in any category or tag row stays out of the sale. A product two rows reach takes the lower price. Add-ons are not discounted.

## Step 3: set the popup

Back on the **General** tab:

1. Switch **Show popup** on to show the sale in a popup on the shop. The popup stops at the sale's end.
2. Under **Popup pictures**, choose up to five pictures from Media. Portrait pictures of about 1200 × 1600 fit best. Several slide by themselves in the order shown. With no picture, the popup shows text only.
3. Choose the **Picture side**: **Right of the text** or **Left of the text**. That applies on computers; phones and tablets show the pictures above the text.
4. Press **Save event**, then **Preview popup**: **On a computer** or **On a phone**. The saved popup opens on the shop in the language chosen in the Language switch. The preview link works for 30 minutes.

A shopper sees the popup once they have spent a little time on the shop, never on arrival, and never on the cart, checkout, payment, account or sign-in pages.

## Step 4: write the message

Open the **Message** tab.

1. Write the **Message** in each language. It is the popup's text and the email to customers.
2. Press **Save event**, then **Send me a test**. The email arrives at your own address in every language.

The message goes out once, starting within a minute of the first **Publish**. For a long list the emails take some time; if you cancel or unpublish the event meanwhile, the emails not sent yet stop. It goes by email and by SMS to the customers who agreed to receive offers on that channel, each in their own language, each with their own unsubscribe link. Unpublishing and publishing again does not send it a second time.

## Step 5: review and publish

Open the **Review** tab.

1. Read **Publish is waiting on:**. Each line is something that holds the publish, such as a title missing in a language, a start time that has passed, or an end further ahead than your planning horizon. Fix each one on its tab and save.
2. Read the reach line: how many customers the message will go to.
3. Read the price table. Every product in the sale is listed with its **Normal price**, its **Sale price** and the **Rule from** which it came (**Product rule**, **Exception**, **Category rule**, **Tag rule** or **Held back**). Two warnings appear in the table:
    - **More than 60% off** does not stop the publish. It is there to catch a typing slip, such as 90 meant as 9.
    - **Rule can't apply to this price** means the rule would give a price of nothing, a price at or above the normal one, or more rupees off than the product costs. That product stays at its normal price until the rule is corrected.
4. The person who holds **Publish to the shop** presses **Publish**.

The confirmation says how many customers the message reaches. Once you confirm, the screen says "Published. The shop counts down from now." and the status becomes **Scheduled**.

## While the sale runs

At the start time the status becomes **Running** and:

- every product in the sale shows its sale price, with a timer to the sale's end on its page;
- carts are priced again on their next read, so an item already in a cart takes the sale price;
- search, the price filters and sorting follow the sale prices.

At the end time the status becomes **Ended**, the prices return to normal and carts are priced again.

### Change a running sale

Open the event from **Events › All Events**. A running sale lets you change the discount rules and its end: under **Dates** the next day you press is the new last day, and **Ends at** is its time. The start stays. Press **Save event**. Every change is checked as at publish.

### Stop early

| Button           | When it shows        | What it does                                                                |
| ---------------- | -------------------- | --------------------------------------------------------------------------- |
| **Unpublish**    | Scheduled            | Takes the event back to **Draft**. The countdown leaves the shop.           |
| **End now**      | Running              | Ends the sale at once. Prices return to normal and the results are kept.    |
| **Cancel event** | Scheduled or Running | Stops the event for good. A running sale's prices return to normal at once. |

Each of the three also stops any emails of the message that have not gone yet.

Only a draft can be deleted. A published event is cancelled instead.

## Read the results

Open an ended sale and go to the **Review** tab. **Results** shows the sale's **Orders**, **Units sold**, **Revenue** and **Discount given**, counted from what was sold at this sale's price on paid orders, and then a row per product with its normal price, sale price, units, revenue and discount. Something sold at another price while the sale ran, such as a business's own price, is not in it. For cloth sold by the metre the two prices are for a metre, and each cut is one unit: 2.3 m counts as 1. A set the sale lowered is one unit, with its pieces' money. Pieces that couldn't be sent are left out, unless that was found after the sale ended: the results are worked out once, at its end. The record keeps the prices themselves, so it reads the same after products change.

## A launch instead of a sale

**Events › New Launch** opens the same form. A launch has a start and no end.

| Part of the form | What differs for a launch                                                                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **General**      | No end time. **Keep a Now live line for (days)** says how long the top bar still shows the launch after it starts. The popup stops 60 days after the start.                                                                                                                                                        |
| **Items**        | Takes the place of Discounts. Pick draft **Categories** (they go live at the start, with their draft products), **Tags** (the draft products with the tag go live at the start) and single draft **Products**. The table shows each item's **Readiness**: **Ready**, or what is **Missing** before it can go live. |
| **Review**       | A product that is not ready holds the publish. After the start, **Launch report** says how many products went live, how many already were, and any that stayed draft.                                                                                                                                              |

At the start, each draft product is checked once more. One that was edited since the publish and has become incomplete stays draft and is named in the report. A launch that has started cannot be undone as a whole: take a product off the shop from the product itself. Cancelling it while its products are still going live stops the rest; what is live stays.

## What can go wrong

| The screen says                                                                      | What it means                                                                                                      | What to do                                                                 |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| "… is missing in …"                                                                  | The shop title or the message is empty in one of the shop's languages.                                             | Switch to that language and write it.                                      |
| "Set a start time" / "Set an end time"                                               | A sale needs both.                                                                                                 | Set them on **General**.                                                   |
| "The start time has passed. Set a new one."                                          | The start is not in the future.                                                                                    | Move the start.                                                            |
| "The end must come after the start"                                                  | The end is at or before the start.                                                                                 | Move the end.                                                              |
| "Pick at least one category, tag or product"                                         | The sale discounts nothing.                                                                                        | Add rows on **Discounts**.                                                 |
| "The rule for … can never apply"                                                     | A rule gives no valid price for any of the item's products.                                                        | Change the rule or its value.                                              |
| "Already in another sale at that time: …"                                            | A product is in another published sale over the same time.                                                         | Take it out of one of the two, or move the dates.                          |
| A line under **Publish is waiting on:** names an item that is gone                   | A product was deleted after it was picked. A category or a tag can't be deleted while a sale or a launch names it. | Remove its row on **Discounts** or **Items**.                              |
| "This event changed after you opened it: …"                                          | Someone else saved it since, or it started or ended.                                                               | Open the event again and make your change on it as it is now.              |
| "This event is already published"                                                    | **Publish** was pressed twice, or by two people.                                                                   | Nothing; it is published.                                                  |
| "Only a draft can be deleted. Cancel a published event instead."                     | **Delete** was pressed on a published event.                                                                       | Use **Cancel event**.                                                      |
| "The browser blocked the preview window. Allow pop-ups for the admin and try again." | The browser stopped the preview from opening.                                                                      | Allow pop-ups for the admin's address.                                     |
| "The test message could not be sent"                                                 | The email service refused or is switched off.                                                                      | Try again; if it stays, ask the Administrator to check the email settings. |
| There is no **Publish** button                                                       | You do not hold **Publish to the shop**.                                                                           | Ask the person who does to open the **Review** tab.                        |

## Behind this guide

- [Launch and sale events](../business-flows/events.md): the lifecycle, how a rule is chosen, the price overlay, the clock, the customer message, the shop's top bar and popup, and the routes.
- [Marketing consent](../business-flows/marketing-consent.md): who receives an offer and how they stop.
- [Media page](../admin/media-page.md): uploading the popup's pictures.
- [Languages](../admin/languages.md): the languages a title and a message must be written in.
- [Bundles](../admin/bundles.md): sets and their own prices.
- [Add a product and put it on sale](./add-a-product-and-put-it-on-sale.md): what a product needs before it can go live.
