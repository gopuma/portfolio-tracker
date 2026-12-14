import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n.jsx';

/**
 * A chart box the reader can make taller: drag the grip under it (or focus it and use the
 * up/down arrow keys) between its original height and `max` times that; double-click the
 * grip to go back. Each box remembers its stretch per viewer, as a factor of `base` (so a
 * chart whose own height changes, like one bar per row, keeps the same proportion).
 *
 * `children` is a function of the current height in pixels, for charts that size parts of
 * themselves from it (the range bar's Brush).
 *
 * While dragging, only the box and a dashed outline follow the pointer; the chart is drawn
 * again at its new height when the drag ends. Redrawing a chart of a thousand bars on every
 * pointer move took a quarter of a second each, which made the drag stutter.
 */
const STORE_KEY = 'strategyLab.heights';
const STEP = 0.05; // per arrow key, as a share of the original height

function readScale(id) {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) || '{}')[id];
    return typeof v === 'number' && isFinite(v) ? v : 1;
  } catch { return 1; }
}
function saveScale(id, scale) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (scale === 1) delete all[id]; else all[id] = scale;
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch { /* a per-viewer convenience: fine to lose */ }
}

export default function ResizableHeight({ id, base, max = 2, children }) {
  const clamp = s => Math.min(max, Math.max(1, s));
  const [scale, setScale] = useState(() => clamp(readScale(id)));
  const [preview, setPreview] = useState(null); // the scale under the pointer while dragging
  const drag = useRef(null);
  useEffect(() => { saveScale(id, scale); }, [id, scale]);

  const height = Math.round(base * scale);
  const shown = Math.round(base * (preview ?? scale));
  // Drawn once per committed height: a drag re-renders this box, not the chart in it.
  const content = useMemo(() => children(height), [height, children]); // eslint-disable-line react-hooks/exhaustive-deps
  const onPointerDown = e => {
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* moves still reach the grip while over it */ }
    drag.current = { y: e.clientY, scale };
  };
  const onPointerMove = e => {
    if (!drag.current) return;
    setPreview(clamp(drag.current.scale + (e.clientY - drag.current.y) / base));
  };
  const onPointerUp = e => {
    if (drag.current && preview != null) setScale(preview);
    drag.current = null;
    setPreview(null);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  const onKeyDown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setScale(s => clamp(s + STEP)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setScale(s => clamp(s - STEP)); }
    if (e.key === 'Home') { e.preventDefault(); setScale(1); }
  };

  return (
    <div className="resizable">
      <div style={{ width: '100%', height: shown, position: 'relative', overflow: preview != null ? 'hidden' : undefined }}>
        <div style={{ width: '100%', height, position: 'relative' }}>{content}</div>
        {preview != null && <div className="resize-outline" style={{ height: shown }} />}
      </div>
      <div
        className="resize-grip" role="separator" aria-orientation="horizontal" tabIndex={0}
        aria-label={t('Chart height')} aria-valuemin={100} aria-valuemax={Math.round(max * 100)} aria-valuenow={Math.round(scale * 100)}
        title={t('Drag to make the chart taller (up to {max}×); double-click to reset', { max })}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => setScale(1)} onKeyDown={onKeyDown}
      >
        <span />
      </div>
    </div>
  );
}
