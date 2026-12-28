/**
 * Seasonal themes: a decorative layer over the whole app at certain times of year. Only
 * decoration changes (a ribbon under the menu, an emoji by the title, a soft glow behind the
 * page, seasonal underlines and a few drifting snowflakes, leaves, petals or bats); the colours
 * that carry meaning — gains, losses, chart series, buttons — stay as they are.
 *
 *   christmas  22 – 28 December: Christmas Day, 3 days either side
 *   halloween  28 October – 3 November: Halloween, 3 days either side
 *   fall       1 September – 30 November, outside the Halloween week (autumn leaves)
 *   spring     1 March – 31 May
 *
 * A holiday wins over the season it falls in.
 *
 * The viewer can switch it off (remembered per browser), and ?season=<name|off|auto> in the
 * address previews a season for this tab until auto is asked for. Applied at import, before
 * anything renders, as one attribute on <html>: data-season.
 */

export const SEASONS = {
  christmas: { emoji: '🎄', label: 'Christmas', particles: ['❄', '❅', '🎁', '❆', '❄', '⭐', '❅', '🔔'] },
  halloween: { emoji: '🎃', label: 'Halloween', particles: ['🎃', '👻'] },
  fall: { emoji: '🍁', label: 'Fall foliage', particles: ['🍁', '🍂'] },
  spring: { emoji: '🌸', label: 'Spring', particles: ['🌸', '🌸', '🍃'] },
};

/**
 * [season, first [month, day], last [month, day], days added either side], holidays first so
 * they win over their season. A last before the first would run into the next year.
 */
const PERIODS = [
  ['christmas', [12, 25], [12, 25], 3],
  ['halloween', [10, 31], [10, 31], 3],
  ['fall', [9, 1], [11, 30], 0],
  ['spring', [3, 1], [5, 31], 0],
];

/** The season for a date (local calendar), or null outside them all. */
export function seasonFor(date = new Date()) {
  const y = date.getFullYear();
  const day = new Date(y, date.getMonth(), date.getDate()).getTime();
  for (const [name, [sm, sd], [em, ed], pad] of PERIODS) {
    const wraps = em < sm;
    // A period that runs into the next year can hold this date from last year's start.
    for (const start of wraps ? [y - 1, y] : [y]) {
      const from = new Date(start, sm - 1, sd - pad).getTime();
      const to = new Date(wraps ? start + 1 : start, em - 1, ed + pad).getTime();
      if (day >= from && day <= to) return name;
    }
  }
  return null;
}

const OFF_KEY = 'seasonOff';       // localStorage: '1' when the viewer switched it off
const PREVIEW_KEY = 'seasonPreview'; // sessionStorage: a season name or 'off', from ?season=

function read(store, key) { try { return store.getItem(key); } catch { return null; } }
function write(store, key, v) { try { if (v == null) store.removeItem(key); else store.setItem(key, v); } catch { /* convenience only */ } }

/** ?season=… → remembered for this tab ('auto' forgets it). */
function takePreviewFromUrl() {
  try {
    const q = new URLSearchParams(window.location.search).get('season');
    if (q == null) return;
    if (q === 'auto') write(sessionStorage, PREVIEW_KEY, null);
    else if (q === 'off' || SEASONS[q]) write(sessionStorage, PREVIEW_KEY, q);
  } catch { /* no window */ }
}

/** { season (or null), shown (on screen now), preview (forced from the address) }. */
export function seasonState(date = new Date()) {
  const preview = typeof window === 'undefined' ? null : read(sessionStorage, PREVIEW_KEY);
  const season = preview && preview !== 'off' ? preview : seasonFor(date);
  const off = preview === 'off' || (!preview && typeof window !== 'undefined' && read(localStorage, OFF_KEY) === '1');
  return { season, shown: !!season && !off, preview: !!preview };
}

export function applySeason(state = seasonState()) {
  const el = document.documentElement;
  if (state.shown) el.dataset.season = state.season;
  else delete el.dataset.season;
}

/** Switch the season's decoration on or off for this browser. */
export function setSeasonShown(on) {
  write(sessionStorage, PREVIEW_KEY, null);
  write(localStorage, OFF_KEY, on ? null : '1');
  const state = seasonState();
  applySeason(state);
  return state;
}

if (typeof window !== 'undefined') {
  takePreviewFromUrl();
  applySeason();
}
