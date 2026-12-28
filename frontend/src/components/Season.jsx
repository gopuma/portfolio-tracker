import { useMemo, useState } from 'react';
import { t } from '../i18n.jsx';
import { SEASONS, seasonState, setSeasonShown } from '../season.js';

/**
 * The seasonal theme's on-screen parts (see season.js): a header switch and the drifting
 * snowflakes and gifts / leaves / petals / pumpkins and ghosts. Both render nothing outside a season.
 */

/** Header switch: the season's emoji and name; pressed while the decoration is on. */
export function SeasonToggle({ state, onChange }) {
  if (!state.season) return null;
  const s = SEASONS[state.season];
  return (
    <button type="button" className="btn ghost lang-toggle season-toggle" aria-pressed={state.shown}
      title={state.shown ? t('{season} theme is on: click to turn it off', { season: t(s.label) }) : t('{season} theme is off: click to turn it on', { season: t(s.label) })}
      onClick={() => onChange(setSeasonShown(!state.shown))}>
      <span aria-hidden="true">{s.emoji}</span> {t(s.label)}
    </button>
  );
}

// A fixed spread of particles: position, size, speed and sway from the index, so they don't
// jump between renders. Christmas gets more, so the snow reads as snowfall.
const COUNT = { christmas: 36 };
const FLAKES = new Set(['❄', '❅', '❆']);
function particles(season) {
  const chars = SEASONS[season].particles;
  const n = COUNT[season] ?? 24;
  return Array.from({ length: n }, (_, i) => {
    const ch = chars[i % chars.length];
    const r = k => ((Math.sin((i + 1) * 12.9898 * k) * 43758.5453) % 1 + 1) % 1;
    return {
      ch,
      left: `${(i / n) * 100 + r(1) * (100 / n)}%`,
      size: `${(FLAKES.has(ch) ? 14 : season === 'halloween' ? 20 : 16) + r(2) * 12}px`,
      dur: `${14 + r(3) * 14}s`,
      delay: `${-r(4) * 28}s`,
      sway: `${(r(5) - 0.5) * 120}px`,
      spin: `${(r(6) - 0.5) * 720}deg`,
      opacity: (0.55 + r(7) * 0.4).toFixed(2),
    };
  });
}

/** The drifting layer: behind nothing interactive, hidden from screen readers and for reduced motion. */
export function SeasonLayer({ state }) {
  const list = useMemo(() => (state.shown ? particles(state.season) : []), [state.shown, state.season]);
  if (!state.shown) return null;
  return (
    <>
      <div className="season-layer" aria-hidden="true">
        {list.map((p, i) => (
          <span key={i} style={{ left: p.left, fontSize: p.size, '--dur': p.dur, '--delay': p.delay, '--sway': p.sway, '--spin': p.spin, '--o': p.opacity }}>{p.ch}</span>
        ))}
      </div>
      {state.season === 'christmas' && <Snowman />}
    </>
  );
}

/** A snowman in the bottom-left corner, waving, for Christmas. Drawn, so it looks the same everywhere. */
function Snowman() {
  return (
    <svg className="season-snowman" viewBox="0 0 110 130" aria-hidden="true" focusable="false">
      <ellipse className="drift" cx="55" cy="123" rx="52" ry="6" />
      <path className="arm" d="M33 63 L11 50 M16 53 L11 44 M16 53 L6 55" />
      <g className="wave">
        <path className="arm" d="M77 63 L99 50 M94 53 L99 44 M94 53 L104 55" />
      </g>
      <ellipse className="ball" cx="55" cy="98" rx="33" ry="25" />
      <ellipse className="ball" cx="55" cy="64" rx="24" ry="19" />
      <circle className="coal" cx="55" cy="60" r="2.2" />
      <circle className="coal" cx="55" cy="69" r="2.2" />
      <circle className="coal" cx="55" cy="78" r="2.2" />
      <circle className="ball" cx="55" cy="34" r="17" />
      <ellipse className="cheek" cx="43.5" cy="40" rx="3.8" ry="2.3" />
      <ellipse className="cheek" cx="66.5" cy="40" rx="3.8" ry="2.3" />
      <ellipse className="coal" cx="49" cy="32" rx="2.4" ry="3" />
      <ellipse className="coal" cx="61" cy="32" rx="2.4" ry="3" />
      <circle className="shine" cx="49.9" cy="30.8" r="0.9" />
      <circle className="shine" cx="61.9" cy="30.8" r="0.9" />
      <path className="nose" d="M55 36 L65 39 L55 40 Z" />
      <path className="smile" d="M51 43.5 Q55 46.5 59 43.5" />
      <rect className="scarf" x="37" y="47" width="36" height="7" rx="3.5" />
      <rect className="scarf" x="60" y="50" width="8" height="16" rx="3" transform="rotate(-10 64 50)" />
      <rect className="hat" x="38" y="17" width="34" height="4" rx="2" />
      <rect className="hat" x="43" y="1" width="24" height="17" rx="2" />
      <rect className="band" x="43" y="13" width="24" height="4" />
      <circle className="berry" cx="63" cy="13" r="2.3" />
    </svg>
  );
}

/** The current state, kept in step when the switch is used. */
export function useSeason() {
  const [state, setState] = useState(seasonState);
  return [state, setState];
}
