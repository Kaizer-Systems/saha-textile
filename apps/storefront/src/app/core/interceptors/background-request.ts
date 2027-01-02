import { HttpContext, HttpContextToken } from '@angular/common/http';

/**
 * Marks a read that has its own empty state, so a failure needs no toast. This stays inside the
 * app: a custom header would also travel to the API and need a CORS allowance there.
 */
export const BACKGROUND_REQUEST = new HttpContextToken<boolean>(() => false);

export const backgroundRequest = (): HttpContext => new HttpContext().set(BACKGROUND_REQUEST, true);

/**
 * Marks a call whose page says itself, in its own alert, what to do when no answer came: the notice would say the same a
 * second time. Any other failure of the call keeps its notice.
 */
export const LOST_ANSWER_ON_PAGE = new HttpContextToken<boolean>(() => false);

export const lostAnswerOnPage = (): HttpContext => new HttpContext().set(LOST_ANSWER_ON_PAGE, true);
