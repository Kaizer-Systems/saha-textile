---
title: Reviews, FAQ, questions and home banners
wide: true
description: How staff moderate product reviews and questions, write FAQ entries, and set the home page hero layout, promo banners and newsletter popup image.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/review
    - apps/admin/src/app/features/faq
    - apps/admin/src/app/features/questions-answers
    - apps/admin/src/app/features/home-banners
    - apps/admin/src/app/core/media/reviews.gateway.ts
    - apps/admin/src/app/core/media/content-blocks.gateway.ts
    - apps/admin/src/app/data-access/services/faq.service.ts
    - apps/admin/src/app/data-access/services/questions-answers.service.ts
    - apps/api/src/media/admin-reviews.controller.ts
    - apps/api/src/media/reviews.service.ts
    - apps/api/src/media/admin-content.controller.ts
    - apps/api/src/catalog/content.controller.ts
    - apps/api/src/catalog/content.service.ts
    - packages/contracts/src/content.ts
    - packages/contracts/src/content-block.ts
    - packages/contracts/src/catalog-write.ts
---

# Reviews, FAQ, questions and home banners

Four sidebar pages shape what shoppers read on the storefront: **Reviews**, **FAQ's**, **Questions and answers** (under **Products**) and **Home banners** (under **Store Front**). This page is for staff who run them and for developers changing their screens or API.

## Reviews

**Reviews** (`/review`, `review.index`) is the moderation queue for customer reviews. A review comes from a signed-in customer with a verified purchase: an order that was delivered and brought them the product. A product that the stock-out note left out of the order whole was never delivered, so that order does not count; one left out in part does. A review carries a star rating, text and optional photos, and stays hidden until a moderator decides.

The table shows **Consumer Name**, **Product Name**, **Review** (title and text), **Rating**, **Status** (`pending`, `approved` or `rejected`), **Photos** (a count), the first photo and **Created At**. Row actions:

- **Photos** (`review.index`) opens **Review photos**, every photo of the review. Pending photos are shown through short-lived signed links.
- **Approve** and **Reject** (`review.edit`).

Approving publishes the review's photos. Rejecting discards them and clears the review's photo list. In both cases the decision, the product's rating aggregate, the request to refresh the product in search and the audit line (`review.approve` or `review.reject`, with who decided and the status, note and number of photos before and after) are saved in one transaction, so the public rating always matches the approved reviews behind it, and the shop's star filter follows within the worker's next pass. Only approved reviews count towards ratings and the shop's review data.

| Method and path                            | Permission     | Purpose                                                                                     |
| ------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/reviews`                       | `review.index` | Reviews with photo previews. Query `status`, `productId`, `page`, `pageSize` (at most 100). |
| `POST /admin/reviews/:reviewId/moderation` | `review.edit`  | Body `{ decision: 'approve' \| 'reject', note }`. The screen sends no note.                 |

Reviews live in `reviews`, the aggregate in `ratingAggregates`.

## Questions and answers

**Questions and answers** (`/qna`, `question_and_answer.index`) lists the questions shoppers ask on a product page. The menu entry, the route and the list's API call ask for the same code. A filter at the top offers **Waiting for an answer** (the default), **Answered** and **Rejected**; the table shows **Question**, **Product Name**, **Asked by** (name and email), **Answer**, **Status** and **Created At**, with search.

Row actions:

- **Answer** (`question_and_answer.edit`) opens a box headed by **Write the answer the customer will see**. Saving publishes the question with its answer. The first answer also emails the asker (**Answer published. The customer has been emailed.**); correcting an answer later stays quiet (**Answer updated.**). When the email did not go, the screen says **Answered** and, below it, **Email: Failed** (MSG91 refused it) or **Email: Waiting** (it goes by itself); one that a switch holds back shows **Answered** alone. The email names the product and the question and links to the product page in English; when the product has been deleted since the question was asked, no email goes.
- **Reject** (`question_and_answer.edit`, with a confirmation) hides the question for good.
- **Delete** (`question_and_answer.destroy`).

Only answered questions are public. A shopper's question is saved as `pending`, and a repeat of the same question is not saved twice.

| Method and path                            | Permission                    |
| ------------------------------------------ | ----------------------------- |
| `GET /admin/catalog/questions`             | `question_and_answer.index`   |
| `POST /admin/catalog/questions/:id/answer` | `question_and_answer.edit`    |
| `POST /admin/catalog/questions/:id/reject` | `question_and_answer.edit`    |
| `DELETE /admin/catalog/questions/:id`      | `question_and_answer.destroy` |

The list accepts `status`, `search`, `page` and `pageSize` (at most 100, default 30). Questions live in `productQuestions`; the asker's email is visible to admin only. Public routes `GET` and `POST /catalog/questions` serve the product page and are rate limited.

## FAQ's

**FAQ's** (`/faq`, `faq.index`) lists entries with **Title**, **Created At** and a **Status** switch, with **Edit** (`faq.edit`) and **Delete** (`faq.destroy`). **Add FAQ's** opens the form. The create page and its save ask for `faq.create`; the edit page, its save and the Status switch ask for `faq.edit`. Add pressed twice, or again after a lost answer, adds one entry.

The edit page's address (`/faq/edit/:id`) holds the entry's own id, and so do the rows ticked for **Delete**: both stay on the same entry when others are added or deleted. An address whose entry was deleted shows “That couldn’t be found. It may have been deleted.” in place of the form.

The form has **Title** (the question), **Description** (the answer), **Scope**, **Categories** and **Products** (shown as the scope needs them) and **Status**. Text is written per language with the Language switch.

| Scope      | Shows on                                                                                     | Needs                  |
| ---------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| `global`   | The shop-wide FAQ page                                                                       | No category or product |
| `category` | A category, its sub-categories and product pages inside them that have their FAQ switched on | At least one category  |
| `product`  | The chosen products                                                                          | At least one product   |
| `mixed`    | Both                                                                                         | At least one of each   |

A product page shows its own questions first, then those of its categories, when **Show FAQ on the product page** is on for the product.

An entry is `draft` or `live`. The API refuses to save a `live` entry unless the question and the answer are written in both English and বাংলা. The status switch in the list saves the entry again with the new status.

A form filled before somebody else saved the entry is refused (`409 stale_revision`): the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. A Status switch pressed on an older list is refused in the same way, and the list reads the entries again.

| Method and path                 | Permission    |
| ------------------------------- | ------------- |
| `GET /admin/catalog/faq`        | `faq.index`   |
| `POST /admin/catalog/faq`       | `faq.create`  |
| `POST /admin/catalog/faq/:id`   | `faq.edit`    |
| `DELETE /admin/catalog/faq/:id` | `faq.destroy` |

`POST /admin/catalog/faq` gives the entry its id. `POST /admin/catalog/faq/:id` replaces the entry and names the copy the form was filled from (`expectedUpdatedAt`); a `displayOrder` left out keeps the entry's place. The list reads every entry. Entries live in `faqEntries`; the public `GET /catalog/faq?productId=&categoryId=` returns live entries for one page. Saves are audited (`catalog.faq.save`, `catalog.faq.remove`).

## Home banners

**Home banners** (`/home-banners`, `theme_option.index`) sets the pictures and words of the home page. Saving needs `theme_option.edit`: without it the layout choice is read only and a slot's Save and Delete are not shown. The page has three parts.

**Hero layout** offers four arrangements, each with the slots it draws:

| Layout                       | Slots                                        |
| ---------------------------- | -------------------------------------------- |
| **Full width**               | Main banner, Slide 2, Slide 3                |
| **Main + side tile**         | Main banner, Side tile                       |
| **Main + two stacked tiles** | Main banner, Top side tile, Bottom side tile |
| **Centre + side tiles**      | Left tile, Main banner, Right tile           |

Picking a layout saves it at once (`PUT /admin/settings/home-hero`). Below it, one form per slot of the chosen layout.

**Promo banners** are two wide banners, **Left promo banner** and **Right promo banner**. **Newsletter popup image** is one banner shown in the newsletter popup.

Each banner form holds:

- **Desktop image** (required, shown from 1200 px wide), **Tablet image** (optional, 768 to 1199 px and phones turned sideways; falls back to the desktop image) and **Phone image** (phones held upright). A phone image is required on wide banners whose image contains text.
- **Image contains text**. Off is recommended: upload a photo without text and type the heading, so it can be translated and stays readable. On means the words are part of the image, and a different image can be set per language.
- **Heading**, **Subheading**, **Button label** and **Alt text** for each active language. When the image contains words, the alt text repeats them.
- **Link** and **Opens another website**.
- **Dates**: the first and the last day it shows, in one box with their times, in India's time. From now on, the end after the start; **No end** keeps it showing. A saved start that has passed may stay.
- **Status**: **Draft**, **Live** or **Archived**.
- **Save** and **Delete**.

| Method and path                        | Permission           |
| -------------------------------------- | -------------------- |
| `GET /admin/content-blocks?ownerType=` | `theme_option.index` |
| `PUT /admin/content-blocks`            | `theme_option.edit`  |
| `DELETE /admin/content-blocks/:key`    | `theme_option.edit`  |
| `GET /admin/settings/home-hero`        | `theme_option.index` |
| `PUT /admin/settings/home-hero`        | `theme_option.edit`  |

A banner is saved by its position and slot, so saving a slot replaces what was there. A form filled before somebody else saved that slot is refused (`409 stale_revision`): the page says "Someone else saved this first. Reload to see their changes." and keeps what was typed. The home page's banners have owner type `home` (positions `hero` and `promo_wide`); the popup has owner type `global` (position `newsletter_popup`). Banners live in `contentBlocks` and the hero layout in `siteSettings`. The slots of every position, and the widest size each needs, are in `packages/contracts/src/content-block.ts` (`BANNER_POSITION_SLOTS`, `BANNER_MAX_DISPLAY_WIDTH`). When Settings › Languages links here with a missing language, only the banners lacking that language are shown.

## Limitations

- The review screen sends no moderation note, although the API accepts one.
