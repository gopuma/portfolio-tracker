/**
 * The one Yahoo Finance client, and the options every call passes.
 *
 * Each call gets its own time limit: yahoo-finance2 hands `fetchOptions` to fetch(), so an
 * AbortSignal there cuts off a request (and the crumb request before it) that hangs. Without
 * one, a single stalled request held up the portfolio page (it waits on a live USD/KRW quote)
 * or the whole nightly refresh, which fetches one instrument after another. Callers already
 * treat a failed request as "no quote" and fall back to the stored close.
 */
import YahooFinance from 'yahoo-finance2';

export const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

// Long enough for a 40-year daily chart on a slow line; short enough not to hang a page.
export const YF_TIMEOUT_MS = Number(process.env.YF_TIMEOUT_MS || 20_000);

/**
 * Module options for one call: validateResult:false (Yahoo's payloads often don't match the
 * library's strict schema) and a fresh time limit. Make a new one per call; a signal that
 * has fired stays aborted.
 */
export const yfOptions = (timeoutMs = YF_TIMEOUT_MS) => ({
  validateResult: false,
  fetchOptions: { signal: AbortSignal.timeout(timeoutMs) },
});
