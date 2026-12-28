import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router';
import { api } from '../api.js';
import { useLiveQuotes } from '../useLiveQuotes.js';
import MptPanel from './MptPanel.jsx';
import PortfolioValueChart from './PortfolioValueChart.jsx';
import PortfolioAnalytics from './PortfolioAnalytics.jsx';
import { DividendCards, DividendTable, hasDividends, useDividendData, withLivePrices, fmtDate } from './DividendPanel.jsx';
import { annualizedReturn } from '../inception.js';
import { t, isKo } from '../i18n.jsx';

function fmtNum(n, d = 2) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
}
// Share counts: whole numbers as before, fractions (0.05 BTC) to as many as 8 decimals.
function fmtShares(n) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 8 });
}
function fmtMoney(n, ccy, d = 0) {
  if (n == null || isNaN(n)) return '–';
  return `${Number(n).toLocaleString(undefined, { maximumFractionDigits: d })} ${ccy || ''}`.trim();
}
function fmtPct(n, d = 1) {
  if (n == null || isNaN(n)) return '–';
  return `${(Number(n) * 100).toFixed(d)}%`;
}
const cls = n => (n == null ? '' : n > 0 ? 'up' : n < 0 ? 'down' : '');
// Cash equivalents are holdings with the reserved symbol CASH:<CCY> (no instrument).
const isCash = s => typeof s === 'string' && s.startsWith('CASH:');
const cashCcy = s => (s || '').slice(5);
const CASH_CURRENCIES = ['USD', 'KRW', 'JPY'];
// Convert a native-currency amount into the portfolio base currency (mirrors the
// backend's convert()) so KRW holdings (e.g. the KRX gold spot) read in dollars.
// Pivots through KRW, so `rates` needs krwPerUsd, plus krwPerJpy for anything in yen.
// An unsupported currency or a missing rate returns null (not valued), matching the
// backend: the holding is left out of the totals and listed in a warning, instead of
// adding ₩10,000,000 to a dollar total as $10,000,000.
function toBase(amount, currency, base, rates) {
  if (amount == null) return null;
  if (currency === base) return amount;
  const { krwPerUsd, krwPerJpy } = typeof rates === 'number' ? { krwPerUsd: rates } : (rates || {});
  const toKrw = (amt, ccy) => {
    if (ccy === 'KRW') return amt;
    if (ccy === 'USD') return krwPerUsd ? amt * krwPerUsd : null;
    if (ccy === 'JPY') return krwPerJpy ? amt * krwPerJpy : null;
    return null;
  };
  const fromKrw = (krw, ccy) => {
    if (krw == null) return null;
    if (ccy === 'KRW') return krw;
    if (ccy === 'USD') return krwPerUsd ? krw / krwPerUsd : null;
    if (ccy === 'JPY') return krwPerJpy ? krw / krwPerJpy : null;
    return null;
  };
  return fromKrw(toKrw(amount, currency), base);
}
// Local 'YYYY-MM-DD' for today, the default trade date.
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const field = { background: 'var(--field-bg)', border: '1px solid var(--field-border)', borderRadius: 6, color: 'var(--text)', padding: '6px 8px', fontSize: 13 };
// Subtle cue that a value is double-click editable.
const editableHint = { borderBottom: '1px dashed var(--text-dim)', paddingBottom: 1 };
// Subtle cue that a price is a live intraday quote rather than the stored close.
const liveHint = { borderBottom: '1px dotted #f5a623', paddingBottom: 1 };

export default function PortfolioDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const [removeMode, setRemoveMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [editShareId, setEditShareId] = useState(null);
  const [shareDraft, setShareDraft] = useState('');
  const [editCostId, setEditCostId] = useState(null);
  const [costDraft, setCostDraft] = useState('');
  const [editAccountId, setEditAccountId] = useState(null);
  const [accountDraft, setAccountDraft] = useState('');
  const [mptOpen, setMptOpen] = useState(false);
  // The holdings panel's tab: 'holdings' or 'dividends'. A link can ask for one with
  // #dividends; otherwise the last one picked.
  const [tab, setTab] = useState(() =>
    window.location.hash === '#dividends' ? 'dividends'
      : window.location.hash === '#holdings' ? 'holdings'
      : (localStorage.getItem('portfolio.tab') || 'holdings'));
  const pickTab = next => {
    setTab(next);
    localStorage.setItem('portfolio.tab', next);
    // Not through the router: a router navigation would scroll the page to the top.
    window.history.replaceState(window.history.state, '', `#${next}`);
  };
  // The Register a Ticker and Add Cash forms, closed behind a button once there are holdings.
  const [adding, setAdding] = useState(false);
  const [sortKey, setSortKey] = useState(null);  // column to sort holdings by
  const [sortDir, setSortDir] = useState('asc'); // 'asc' | 'desc'
  const [ver, setVer] = useState(0);             // bumped on every reload so the value chart refetches after edits

  const load = () => api.portfolioById(id).then(d => { setData(d); setVer(v => v + 1); }).catch(e => setErr(e.message));
  useEffect(() => { setLoading(true); load().finally(() => setLoading(false)); /* eslint-disable-next-line */ }, [id]);

  // Actual year-to-date profit (purchase dates, exchange rates and dividends counted) and the
  // year-end review built on it, refetched after every reload so a ledger edit shows up.
  const [review, setReview] = useState(null);
  const ytdProfit = review?.currencies || null;
  useEffect(() => {
    let cancelled = false;
    api.portfolioYtdProfit(id)
      .then(d => { if (!cancelled) setReview(d); })
      .catch(() => { if (!cancelled) setReview(null); });
    return () => { cancelled = true; };
  }, [id, ver]);

  // Live intraday prices for the held securities. Called before the early returns below
  // so the hook order stays stable across loading/error renders. Cash has no symbol.
  const liveSymbols = (data?.holdings || []).filter(h => !isCash(h.symbol)).map(h => h.symbol);
  const { quotes: liveQuotes, err: liveErr } = useLiveQuotes(liveSymbols);
  // Dividend yield, yield on cost and total return: cards up top, per-holding table below.
  const dividendsStored = useDividendData(id, ver);

  const deletePortfolio = async () => {
    if (!window.confirm(t('Delete portfolio "{name}" and all its holdings? This cannot be undone.', { name: data?.name }))) return;
    try { await api.deletePortfolio(id); navigate('/portfolios'); }
    catch (e) { window.alert(t('Failed to delete: {err}', { err: e.message })); }
  };

  const startRename = () => { setNameDraft(data.name); setEditingName(true); };
  const saveName = async () => {
    const n = nameDraft.trim();
    setEditingName(false);
    if (!n || n === data.name) return;
    try { await api.renamePortfolio(id, n); load(); }
    catch (e) { window.alert(t('Rename failed: {err}', { err: e.message })); }
  };

  if (loading) return <div className="loading">{t('Loading portfolio…')}</div>;
  if (err) return <div className="error">{t('Failed to load: {err}', { err })}</div>;
  if (!data) return null;

  const ccy = data.base_currency;
  // Won-denominated mirror of the value totals (shown only for non-KRW portfolios).
  const krwPerUsd = data.krw_per_usd;
  // Both rates, in the shape toBase() wants — krwPerJpy is only needed for yen positions.
  const fxRates = { krwPerUsd, krwPerJpy: data.krw_per_jpy };
  const toKrw = (v) => (v == null ? null : ccy === 'KRW' ? v : (krwPerUsd ? v * krwPerUsd : null));
  const showKrwCards = ccy !== 'KRW' && krwPerUsd != null;

  // ---- Live intraday overlay ------------------------------------------------
  // Swap each holding's stored close for its live quote where one exists and recompute
  // everything derived from it. Purely a view concern: nothing here is persisted, so a
  // reload falls back to the stored closes until the next scheduled refresh.
  //
  // Every stored return has the form latest/then − 1, so the window's start price is
  // latest/(1+ret). Backing that out lets the return columns follow the live price
  // exactly, without refetching the start closes. Works for values as well as prices
  // (the portfolio totals are sums of shares × price), hence the shared helper.
  const reprice = (storedRet, storedEnd, liveEnd) => {
    if (storedRet == null || storedEnd == null || liveEnd == null) return storedRet ?? null;
    const start = Number(storedEnd) / (1 + Number(storedRet));
    return start > 0 ? Number(liveEnd) / start - 1 : storedRet;
  };

  const holdings = data.holdings.map(h => {
    const q = isCash(h.symbol) ? null : liveQuotes?.[h.symbol];
    const px = q?.price;
    // No quote (synthetic symbols like KRX-GOLD-SPOT, or a failed fetch) — keep stored.
    if (px == null || !(Number(h.latest_close) > 0)) return h;
    return {
      ...h,
      latest_close: Number(px),
      market_value: Number(px) * Number(h.shares),
      market_value_base: toBase(Number(px) * Number(h.shares), h.currency, ccy, fxRates),
      return_inception: reprice(h.return_inception, h.latest_close, px),
      return_ytd: reprice(h.return_ytd, h.latest_close, px),
      return_1y: reprice(h.return_1y, h.latest_close, px),
      return_3y: reprice(h.return_3y, h.latest_close, px),
      return_5y: reprice(h.return_5y, h.latest_close, px),
      // 'REGULAR' means the market is open and this is a genuinely live tick.
      is_live: q.market_state === 'REGULAR',
      // Even when closed, the quote can be *newer* than our stored close — a session that
      // has ended but that the nightly refresh hasn't picked up yet. That still moves the
      // totals, so it has to be flagged too, or the figures shift with nothing explaining it.
      is_ahead: Number(px) !== Number(h.latest_close),
    };
  });
  // Priced in their own currency but with no rate into the base one: left out of the totals.
  const unvalued = holdings.filter(h => h.market_value != null && h.market_value_base == null);
  const anyLive = holdings.some(h => h.is_live);
  const anyAhead = holdings.some(h => h.is_ahead);
  const overlaid = holdings.some((h, i) => h !== data.holdings[i]);

  // Recompute the totals from the overlaid holdings, mirroring the server's formulas
  // (portfolios.js) so live and stored figures never get mixed in one number. Cost basis
  // is untouched — cost doesn't move intraday.
  const st = data.totals;
  const liveValue = holdings.reduce((a, h) => a + (Number(h.market_value_base) || 0), 0);
  const liveSecValue = holdings.reduce((a, h) => a + (isCash(h.symbol) ? 0 : Number(h.market_value_base) || 0), 0);
  const tot = !overlaid ? st : {
    ...st,
    market_value: liveValue,
    securities_value: liveSecValue,
    cash_value: liveValue - liveSecValue,
    gain: liveValue - st.cost_basis,
    return_inception: reprice(st.return_inception, st.securities_value, liveSecValue),
    return_ytd: reprice(st.return_ytd, st.securities_value, liveSecValue),
    return_inception_with_cash: reprice(st.return_inception_with_cash, st.market_value, liveValue),
    return_ytd_with_cash: reprice(st.return_ytd_with_cash, st.market_value, liveValue),
  };
  // Since the first purchase, per year: every buy and sale from its own date to today's
  // securities value (live when the quotes are).
  const annualized = annualizedReturn(data.inception?.flows, new Date().toISOString().slice(0, 10), tot.securities_value);
  // Weights follow the live values so the column still sums to 100%.
  if (overlaid && liveValue > 0) {
    for (const h of holdings) h.weight = (Number(h.market_value_base) || 0) / liveValue;
  }
  // ---------------------------------------------------------------------------

  // The dividend figures follow the same live prices as the cards above.
  const dividends = withLivePrices(
    dividendsStored,
    overlaid ? Object.fromEntries(holdings.filter(h => !isCash(h.symbol)).map(h => [h.symbol, h.latest_close])) : null,
  );

  // Show the securities/cash split on the value & cost cards only when cash is held.
  const hasCash = (tot.cash_value || 0) > 0;
  // Distinct account labels already used in this portfolio — offered as suggestions in the add forms.
  const accounts = [...new Set(holdings.map(h => (h.account || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  // Cash doesn't count toward the securities cap.
  const securityCount = holdings.filter(h => !isCash(h.symbol)).length;
  const full = securityCount >= data.max_holdings;
  const hasHoldings = holdings.length > 0;
  // The Dividends tab, once the portfolio has dividends to show (they load after the page).
  const showDivTab = hasHoldings && hasDividends(dividends);
  const shownTab = showDivTab ? tab : 'holdings';

  // MPT optimizes over distinct instruments, so collapse multiple lots of the
  // same symbol into one, summing their weights. Cash is excluded (not tradable).
  const mptWeights = {};
  for (const h of holdings) {
    if (isCash(h.symbol)) continue;
    mptWeights[h.symbol] = (mptWeights[h.symbol] || 0) + (h.weight || 0);
  }
  const mptSymbols = Object.keys(mptWeights);

  // Click a header to sort by that column; click again to flip direction.
  const onSort = (key) => {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir('asc'); }
  };
  const sortedHoldings = (() => {
    if (!sortKey) return holdings;
    const dir = sortDir === 'asc' ? 1 : -1;
    const isBlank = v => v == null || v === '' || (typeof v === 'number' && isNaN(v));
    return [...holdings].sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      // Always sort blanks/nulls to the bottom, regardless of direction.
      if (isBlank(av) && isBlank(bv)) return 0;
      if (isBlank(av)) return 1;
      if (isBlank(bv)) return -1;
      if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv)) * dir;
      return (av - bv) * dir;
    });
  })();

  const exitRemoveMode = () => { setRemoveMode(false); setSelected(new Set()); };
  const toggle = (hid) => setSelected(prev => {
    const n = new Set(prev);
    n.has(hid) ? n.delete(hid) : n.add(hid);
    return n;
  });
  const allSelected = hasHoldings && holdings.every(h => selected.has(h.id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(holdings.map(h => h.id)));

  const startEditShares = (h) => { setEditShareId(h.id); setShareDraft(String(Number(h.shares))); };
  const saveShares = async (h) => {
    const n = Number(shareDraft);
    setEditShareId(null);
    if (!(n > 0) || n === Number(h.shares)) return;
    try { await api.updateHolding(id, h.id, { shares: n }); load(); }
    catch (e) { window.alert(t('Update failed: {err}', { err: e.message })); }
  };

  const startEditCost = (h) => { setEditCostId(h.id); setCostDraft(String(h.cost_price)); };
  const saveCost = async (h) => {
    const n = Number(costDraft);
    setEditCostId(null);
    if (!(n > 0) || n === Number(h.cost_price)) return;
    try { await api.updateHolding(id, h.id, { cost_price: n }); load(); }
    catch (e) { window.alert(t('Update failed: {err}', { err: e.message })); }
  };

  const startEditAccount = (h) => { setEditAccountId(h.id); setAccountDraft(h.account || ''); };
  const saveAccount = async (h) => {
    const v = accountDraft.trim();
    setEditAccountId(null);
    if (v === (h.account || '')) return; // unchanged (account may legitimately be blank)
    try { await api.updateHolding(id, h.id, { account: v }); load(); }
    catch (e) { window.alert(t('Update failed: {err}', { err: e.message })); }
  };

  const removeSelected = async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    const syms = holdings.filter(h => selected.has(h.id)).map(h => h.symbol);
    if (!window.confirm(t(ids.length > 1 ? 'Remove {n} holdings ({syms}) from this portfolio?' : 'Remove {n} holding ({syms}) from this portfolio?', { n: ids.length, syms: syms.join(', ') }))) return;
    try { await Promise.all(ids.map(hid => api.removeHolding(id, hid))); }
    catch (e) { window.alert(t('Some removals failed: {err}', { err: e.message })); }
    finally { exitRemoveMode(); load(); }
  };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <Link to="/portfolios">← {t('Portfolios')}</Link>
          {editingName ? (
            <input
              autoFocus
              value={nameDraft}
              onChange={e => setNameDraft(e.target.value)}
              onBlur={saveName}
              onKeyDown={e => { if (e.key === 'Enter') saveName(); else if (e.key === 'Escape') setEditingName(false); }}
              style={{ margin: '8px 0 0', fontSize: 28, fontWeight: 600, background: 'var(--panel-2)', border: '1px solid var(--accent)', borderRadius: 6, color: 'var(--text)', padding: '2px 8px', width: 'min(420px, 80vw)' }}
            />
          ) : (
            <h1 style={{ margin: '8px 0 0', cursor: 'text' }} onDoubleClick={startRename} title={t('Double-click to rename')}>
              {data.name}
            </h1>
          )}
          <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 4 }}>
            {t('Base currency {ccy} · {n}/{max} holdings', { ccy, n: securityCount, max: data.max_holdings })}
            {data.krw_per_usd ? <> · USD/KRW {fmtNum(data.krw_per_usd)}</> : null}
            {/* Only worth the space once something is actually held in yen. */}
            {data.krw_per_jpy && data.holdings.some(h => h.currency === 'JPY')
              ? <> · JPY/KRW {fmtNum(data.krw_per_jpy)}</> : null}
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          {/* The year-end review lives on its own page (PortfolioReview). */}
          {review?.currencies && (
            <Link className="btn" to={`/portfolios/${id}/review`} title={t('Read this portfolio’s year-end investment review')}>
              {t('{year} review', { year: review.year })}
            </Link>
          )}
          <button
            className="btn ghost"
            onClick={deletePortfolio}
            disabled={hasHoldings}
            title={hasHoldings ? t('Remove all holdings first to delete this portfolio') : t('Delete this portfolio')}
            style={hasHoldings
              ? { color: 'var(--text-dim)', borderColor: 'var(--border)', cursor: 'not-allowed' }
              : { color: 'var(--red)', borderColor: 'var(--red)' }}
          >
            {t('Delete portfolio')}
          </button>
        </div>
      </div>

      {/* Says why the value figures differ from the stored ones, and that nothing is saved. */}
      {(anyAhead || liveErr) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-dim)', marginBottom: 12 }}>
          {anyAhead && (
            <>
              <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: '#f5a623' }} />
              {anyLive
                ? t('Live prices — value, gain and returns update every minute.')
                : t('Prices newer than the last stored close — markets are shut, but this session has not been saved yet.')}
              {' '}{t('Not saved; the stored close stays the record.')}
            </>
          )}
          {liveErr && <span style={{ color: 'var(--red)' }}>{t('Live quotes unavailable ({err}) — showing stored closes.', { err: liveErr })}</span>}
        </div>
      )}

      {unvalued.length > 0 && (
        <div className="error" style={{ fontSize: 13, marginBottom: 12 }}>
          {t('Not counted in the totals: {list}. There is no exchange rate to convert {ccys} into {base}.', {
            list: unvalued.map(h => h.symbol).join(', '),
            ccys: [...new Set(unvalued.map(h => h.currency))].join(', '),
            base: ccy,
          })}
        </div>
      )}

      <div className="grid-6">
        {/* Market Value, Cost Basis and Total Gain are the same amounts in won, so each
            card carries its KRW figure under the base-currency one. */}
        <Metric
          label="Market Value" value={fmtMoney(tot.market_value, ccy)}
          alt={showKrwCards && fmtMoney(toKrw(tot.market_value), 'KRW')}
          sub={hasCash && <SecCashSub securities={tot.securities_value} cash={tot.cash_value} ccy={ccy} fmt={fmtMoney} />}
        />
        <Metric
          label="Cost Basis" value={fmtMoney(tot.cost_basis, ccy)}
          alt={showKrwCards && fmtMoney(toKrw(tot.cost_basis), 'KRW')}
          sub={hasCash && <SecCashSub securities={tot.securities_cost} cash={tot.cash_value} ccy={ccy} fmt={fmtMoney} />}
        />
        <Metric
          label="Total Gain" value={fmtMoney(tot.gain, ccy)} color={cls(tot.gain)}
          alt={showKrwCards && <span className={cls(tot.gain)}>{fmtMoney(toKrw(tot.gain), 'KRW')}</span>}
        />
        <Metric
          label="Inception" value={fmtPct(tot.return_inception)} color={cls(tot.return_inception)}
          caption={data.inception?.first_date && t('Since {date}', { date: fmtDate(data.inception.first_date) })}
          sub={<>
            <AnnualizedSub value={annualized} />
            {hasCash && <div><CashInclSub value={tot.return_inception_with_cash} /></div>}
          </>}
          title={t('Inception: what the shares you hold are worth against what you paid for them. Annualized: the yearly rate that turns every purchase and sale, each from its own date, into today’s value (money-weighted), at today’s exchange rates. Shown after a year of history.')}
        />
        <Metric
          label="YTD" value={fmtPct(tot.return_ytd)} color={cls(tot.return_ytd)}
          sub={hasCash && <CashInclSub value={tot.return_ytd_with_cash} />}
          caption={t('Today’s holdings, as if owned since Jan 1. Prices only.')}
          title={t("Looks only at the shares you own today. Pretends you owned them since Jan 1. Ignores when you bought, exchange-rate changes and dividends. Answers: how good is my current mix?")}
        />
        <YtdProfitCard
          p={ytdProfit?.[ccy]} ccy={ccy} krw={showKrwCards ? ytdProfit?.KRW : null}
          reviewTo={review?.currencies ? `/portfolios/${id}/review` : null} year={review?.year}
        />
      </div>

      {hasHoldings && <DividendCards data={dividends} />}

      {hasHoldings && <PortfolioValueChart portfolioId={id} base={ccy} reloadKey={ver} />}

      <div className="panel">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
          {showDivTab ? (
            <div className="panel-tabs" role="tablist">
              {[['holdings', t('Holdings')], ['dividends', t('Dividends')]].map(([key, label]) => (
                <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={shownTab === key}
                  aria-controls="holdings-tabpanel" className={shownTab === key ? 'on' : undefined}
                  onClick={() => pickTab(key)}>
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <h2 style={{ margin: 0 }}>{t('Holdings')}</h2>
          )}
          {hasHoldings && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginLeft: 'auto', justifyContent: 'flex-end' }}>
              <button className={`btn${adding ? '' : ' ghost'}`} aria-expanded={adding} onClick={() => setAdding(a => !a)}>
                {adding ? t('Close the forms') : t('+ Add a holding or cash')}
              </button>
              {shownTab !== 'holdings' ? null : !removeMode ? (
                <button className="btn ghost" onClick={() => setRemoveMode(true)} style={{ color: 'var(--red)', borderColor: 'var(--red)' }}>
                  {t('Remove')}
                </button>
              ) : (
                <>
                  <button className="btn" onClick={removeSelected} disabled={selected.size === 0} style={{ background: 'var(--red)' }}>
                    {t('Remove selected ({n})', { n: selected.size })}
                  </button>
                  <button className="btn ghost" onClick={exitRemoveMode}>{t('Cancel')}</button>
                </>
              )}
            </div>
          )}
        </div>
        {(adding || !hasHoldings) && (
          <div className="add-forms">
            <AddHoldingForm portfolioId={id} full={full} onAdded={load} embedded accounts={accounts} holdings={holdings} />
            <AddCashForm portfolioId={id} onAdded={load} embedded accounts={accounts} />
          </div>
        )}

        <div id="holdings-tabpanel" role={showDivTab ? 'tabpanel' : undefined} aria-labelledby={showDivTab ? `tab-${shownTab}` : undefined}>
        {shownTab === 'dividends' ? (
          <DividendTable data={dividends} />
        ) : holdings.length === 0 ? (
          <div className="loading">{t('No holdings yet — register a ticker above.')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  {removeMode && (
                    <th style={{ width: 28 }}>
                      <input type="checkbox" checked={allSelected} onChange={toggleAll} title={t('Select all')} style={{ cursor: 'pointer', width: 18, height: 18 }} />
                    </th>
                  )}
                  <SortTh label="Symbol" col="symbol" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Account *" col="account" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Shares *" col="shares" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Cost *" col="cost_price" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Price" col="latest_close" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} title={t("Live while the holding's market is open (dotted underline), otherwise the last stored close")} />
                  <SortTh label={t('Value ({ccy})', { ccy })} col="market_value_base" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Weight" col="weight" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="Inception" col="return_inception" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="1Y" col="return_1y" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="3Y" col="return_3y" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  <SortTh label="5Y" col="return_5y" num sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                </tr>
              </thead>
              <tbody>
                {sortedHoldings.map(h => (
                  <tr key={h.id} style={removeMode && selected.has(h.id) ? { background: 'var(--panel-2)' } : undefined}>
                    {removeMode && (
                      <td>
                        <input type="checkbox" checked={selected.has(h.id)} onChange={() => toggle(h.id)} title={t('Select {name}', { name: h.symbol })} style={{ cursor: 'pointer', width: 18, height: 18 }} />
                      </td>
                    )}
                    <td>
                      {isCash(h.symbol) ? (
                        <>
                          <span>💵 {t('Cash')}</span>
                          <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{cashCcy(h.symbol)}</div>
                        </>
                      ) : (
                        <>
                          <Link to={`/instruments/${encodeURIComponent(h.symbol)}`}>{h.symbol}</Link>
                          <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{h.display_name}</div>
                        </>
                      )}
                    </td>
                    <td
                      onDoubleClick={() => !removeMode && startEditAccount(h)}
                      title={removeMode ? undefined : t('Double-click to edit account')}
                      style={removeMode ? { fontSize: 12 } : { cursor: 'pointer', fontSize: 12 }}
                    >
                      {editAccountId === h.id ? (
                        <input
                          autoFocus
                          type="text"
                          maxLength={64}
                          value={accountDraft}
                          onChange={e => setAccountDraft(e.target.value)}
                          onBlur={() => saveAccount(h)}
                          onKeyDown={e => { if (e.key === 'Enter') saveAccount(h); else if (e.key === 'Escape') setEditAccountId(null); }}
                          placeholder={t('e.g. Roth')}
                          style={{ ...field, width: 120 }}
                        />
                      ) : (
                        <span style={{ ...editableHint, color: h.account ? 'var(--text)' : 'var(--text-dim)' }}>{h.account || '—'}</span>
                      )}
                    </td>
                    <td
                      className="num"
                      onDoubleClick={() => !removeMode && startEditShares(h)}
                      title={removeMode ? undefined : t('Double-click to edit shares')}
                      style={removeMode ? undefined : { cursor: 'pointer' }}
                    >
                      {editShareId === h.id ? (
                        <input
                          autoFocus
                          type="number"
                          min="0"
                          step="any"
                          value={shareDraft}
                          onChange={e => setShareDraft(e.target.value)}
                          onBlur={() => saveShares(h)}
                          onKeyDown={e => { if (e.key === 'Enter') saveShares(h); else if (e.key === 'Escape') setEditShareId(null); }}
                          style={{ ...field, width: 90, textAlign: 'right' }}
                        />
                      ) : (
                        <span style={editableHint}>{fmtShares(h.shares)}</span>
                      )}
                    </td>
                    <td
                      className="num"
                      onDoubleClick={() => !removeMode && !isCash(h.symbol) && startEditCost(h)}
                      title={removeMode || isCash(h.symbol) ? undefined : t('Double-click to edit cost basis')}
                      style={removeMode || isCash(h.symbol) ? undefined : { cursor: 'pointer' }}
                    >
                      {isCash(h.symbol) ? (
                        <span style={{ color: 'var(--text-dim)' }}>—</span>
                      ) : editCostId === h.id ? (
                        <input
                          autoFocus
                          type="number"
                          min="0"
                          step="any"
                          value={costDraft}
                          onChange={e => setCostDraft(e.target.value)}
                          onBlur={() => saveCost(h)}
                          onKeyDown={e => { if (e.key === 'Enter') saveCost(h); else if (e.key === 'Escape') setEditCostId(null); }}
                          style={{ ...field, width: 100, textAlign: 'right' }}
                        />
                      ) : (
                        <>
                          <span style={editableHint}>{fmtNum(h.cost_price)}</span> <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{h.currency}</span>
                          {h.currency !== ccy && h.cost_price != null && krwPerUsd && (
                            <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>≈ {fmtMoney(toBase(h.cost_price, h.currency, ccy, fxRates), ccy, 2)}</div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="num">
                      {isCash(h.symbol) ? (
                        <span style={{ color: 'var(--text-dim)' }}>—</span>
                      ) : (
                        <>
                          {h.is_ahead
                            ? <span
                                style={liveHint}
                                title={h.is_live
                                  ? t('Live price — market open. Not stored; reverts to the last close on reload.')
                                  : t('Newer than the last stored close — this session has not been saved yet. Not stored; reverts on reload.')}
                              >{fmtNum(h.latest_close)}</span>
                            : fmtNum(h.latest_close)}
                          {h.currency !== ccy && h.latest_close != null && krwPerUsd && (
                            <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>≈ {fmtMoney(toBase(h.latest_close, h.currency, ccy, fxRates), ccy, 2)}</div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="num">{fmtMoney(h.market_value_base, ccy)}</td>
                    <td className="num">{fmtPct(h.weight, 0)}</td>
                    <td className={`num ${cls(h.return_inception)}`}>{isCash(h.symbol) ? <span style={{ color: 'var(--text-dim)' }}>—</span> : fmtPct(h.return_inception)}</td>
                    <td className={`num ${cls(h.return_1y)}`}>{fmtPct(h.return_1y)}</td>
                    <td className={`num ${cls(h.return_3y)}`}>{fmtPct(h.return_3y)}</td>
                    <td className={`num ${cls(h.return_5y)}`}>{fmtPct(h.return_5y)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 12, marginBottom: 0 }}>
              {t('* can be edited by double clicking')}
            </p>
          </div>
        )}
        {shownTab === 'holdings' && mptSymbols.length >= 2 && (mptOpen ? (
          <MptPanel
            symbols={mptSymbols}
            currentWeights={mptWeights}
            onClose={() => setMptOpen(false)}
          />
        ) : (
          <div style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => setMptOpen(true)}>{t('✦ Suggest optimal allocation (MPT)')}</button>
          </div>
        ))}
        </div>
      </div>

      {hasHoldings && (
        <PortfolioAnalytics
          portfolioId={id}
          nameBySym={Object.fromEntries(holdings.map(h => [h.symbol, h.display_name]))}
          reloadKey={ver}
        />
      )}
    </>
  );
}

// `alt` is the same figure in a second currency, shown right under the headline value.
function Metric({ label, value, color, sub, title, caption, alt }) {
  return (
    <div className="panel" title={title}>
      <div className="metric-label">{t(label)}</div>
      <div className={`metric ${color || ''}`} style={{ fontSize: 20 }}>{value}</div>
      {alt && <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 2 }}>{alt}</div>}
      {caption && <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 4, lineHeight: 1.4 }}>{caption}</div>}
      {sub && <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 6, lineHeight: 1.5 }}>{sub}</div>}
    </div>
  );
}

// What the securities actually made since Jan 1, in one currency (see the backend's
// services/periodProfit.js): the money-weighted return, and how much came from prices
// and the exchange rate versus dividends.
//
// `krw` is the same year computed in won. Unlike the other cards it is NOT a conversion:
// each purchase and dividend is valued at its own day's rate, so a moving won makes the
// two differ (even in sign), and the won figure carries its own % beside it.
function YtdProfitCard({ p, ccy, label = 'YTD Profit', reviewTo, year, krw }) {
  if (!p) return <Metric label={label} value="–" />;
  return (
    <Metric
      label={label}
      value={fmtMoney(p.profit, ccy)}
      color={cls(p.profit)}
      alt={krw && (
        <span title={t('YTD Profit differs by currency. When the won strengthens, dollar holdings lose value in won and won holdings gain value in dollars. The same year can be a loss in won and a gain in dollars.')}>
          <span className={cls(krw.profit)}>{fmtMoney(krw.profit, 'KRW')}</span>
          {' · '}<span className={cls(krw.return)}>{fmtPct(krw.return)}</span>
        </span>
      )}
      caption={t('Your money, from the day you bought. With exchange rates and dividends.')}
      title={t('Counts each purchase from the day you bought it, at the price you paid. Includes exchange-rate changes and dividends after tax. Answers: how much did my money really make? The % is profit ÷ (Dec 31 value + purchases).')}
      sub={
        <>
          <div><span className={cls(p.return)} style={{ fontSize: 13, fontWeight: 600 }}>{fmtPct(p.return)}</span> {t('on money invested')}</div>
          <div>{t('Prices & FX')} {fmtMoney(p.price_and_fx, ccy)} · {t('Dividends')} {fmtMoney(p.dividends, ccy)}</div>
          {p.missing?.length > 0 && <div style={{ color: 'var(--amber)' }}>{t('No price or exchange rate for: {list}', { list: p.missing.join(', ') })}</div>}
          {reviewTo && <div style={{ marginTop: 6 }}><Link to={reviewTo}>{t('Read the {year} review →', { year })}</Link></div>}
        </>
      }
    />
  );
}

// Cash-inclusive return shown beneath the securities-only headline on the YTD /
// Inception cards — larger and color-coded so it stands out as a secondary figure.
function CashInclSub({ value }) {
  return (
    <span style={{ marginTop: 2, display: 'inline-block' }}>
      <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{t('incl. cash')} </span>
      <span className={cls(value)} style={{ fontSize: 13, fontWeight: 600 }}>{fmtPct(value)}</span>
    </span>
  );
}

// The Inception card's yearly figure; under a year of history there is none to show.
function AnnualizedSub({ value }) {
  return (
    <div>
      <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{t('annualized')} </span>
      {value == null
        ? <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{t('after a year')}</span>
        : <span className={cls(value)} style={{ fontSize: 13, fontWeight: 600 }}>{fmtPct(value)}</span>}
    </div>
  );
}

// Breakdown sub-line for the value/cost cards: securities vs. cash, in the given currency.
function SecCashSub({ securities, cash, ccy, fmt }) {
  return (
    <>
      <div>{t('Securities')} {fmt(securities, ccy)}</div>
      <div>{t('Cash')} <span style={{ color: 'var(--text)' }}>{fmt(cash, ccy)}</span></div>
    </>
  );
}

// Clickable, sortable table header. Shows ▲/▼ on the active column.
function SortTh({ label, col, num, sortKey, sortDir, onSort, title }) {
  const active = sortKey === col;
  return (
    <th
      className={num ? 'num' : undefined}
      onClick={() => onSort(col)}
      style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
      title={title ? `${title} — ${t('click to sort')}` : t('Click to sort')}
    >
      {t(label)}<span style={{ opacity: active ? 1 : 0.25, marginLeft: 4 }}>{active ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </th>
  );
}

// Register a ticker by searching for it by name or symbol, picking a match, then
// entering volume. Price auto-fills with the latest close but can be overridden.
// When the pick already exists in this portfolio under the same account, the form also
// offers to set the lot's resulting AVERAGE cost — the number a broker actually shows —
// instead of leaving it to fall out of the individual buy prices.
function AddHoldingForm({ portfolioId, full, onAdded, embedded, accounts = [], holdings = [] }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [focused, setFocused] = useState(false); // search box has focus
  const [selected, setSelected] = useState(null); // { symbol, name }
  const [meta, setMeta] = useState(null);          // { currency, price }
  const [metaLoading, setMetaLoading] = useState(false);
  const [shares, setShares] = useState('');
  const [price, setPrice] = useState('');
  const [avgCost, setAvgCost] = useState(''); // optional override of the lot's resulting average
  const [account, setAccount] = useState(''); // optional label so the same ticker can be added per account
  // The day the shares were bought. Dividends count only for shares held before each
  // ex-dividend date, so a purchase entered late must carry its real date.
  const [tradeDate, setTradeDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [highlight, setHighlight] = useState(0); // keyboard-highlighted result index
  const activeRef = useRef(null);

  // Debounced name/symbol search (skips once a stock is selected).
  useEffect(() => {
    if (selected || query.trim().length < 2) { setResults([]); return; }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      api.searchSymbols(query.trim())
        .then(r => { if (!cancelled) { setResults(r.results || []); setShowResults(true); setHighlight(0); } })
        .catch(() => { if (!cancelled) setResults([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, selected]);

  // Keep the highlighted row scrolled into view.
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }); }, [highlight]);

  // Arrow keys navigate the dropdown; Enter picks; Escape closes.
  const onSearchKeyDown = (e) => {
    if (!showResults || results.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(h => Math.min(h + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(h => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = results[highlight]; if (r) choose(r); }
    else if (e.key === 'Escape') { e.preventDefault(); setShowResults(false); }
  };

  const choose = async (r) => {
    setSelected(r);
    setResults([]); setShowResults(false); setErr(null); setOk(null);
    setMetaLoading(true); setMeta(null); setPrice('');
    try {
      const m = await api.lookup(r.symbol);
      setMeta(m);
      if (m.price != null) setPrice(String(m.price)); // auto-fill latest close
    } catch {
      setMeta(null);
    } finally {
      setMetaLoading(false);
    }
  };

  const clearSelection = () => { setSelected(null); setMeta(null); setQuery(''); setShares(''); setPrice(''); setAvgCost(''); setAccount(''); setTradeDate(today()); setErr(null); };

  // The lot this buy would land in — same ticker AND same account. Present means we're
  // adding volume to something already held, so its average cost is worth showing.
  const existingLot = selected
    ? holdings.find(h => h.symbol === selected.symbol && (h.account || '') === account.trim())
    : null;

  const submit = async (e) => {
    e?.preventDefault();
    const sh = Number(shares);
    if (!selected || !(sh > 0)) { setErr(t('Pick a stock and enter a positive volume')); return; }
    setBusy(true); setErr(null); setOk(null);
    try {
      const body = { symbol: selected.symbol, shares: sh };
      if (price !== '' && Number(price) > 0) body.price = Number(price);
      if (avgCost !== '' && Number(avgCost) > 0) body.avg_cost = Number(avgCost);
      if (account.trim()) body.account = account.trim();
      if (tradeDate) body.trade_date = tradeDate;
      const r = await api.addHolding(portfolioId, body);
      setOk(`${t('Added')} ${r.symbol}${r.account ? ` (${r.account})` : ''} — ${fmtShares(r.shares)} @ ${fmtNum(r.cost_price)} ${r.currency}`);
      setSelected(null); setMeta(null); setQuery(''); setShares(''); setPrice(''); setAvgCost(''); setAccount(''); setTradeDate(today());
      onAdded?.();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? '' : 'panel'} style={embedded ? { marginBottom: 16 } : undefined}>
      <h2 style={{ marginTop: 0 }}>{t('Register a Ticker')}</h2>
      {full ? (
        <div style={{ color: 'var(--amber)', fontSize: 13 }}>{t('This portfolio is full (max 30 holdings). Remove one to add another.')}</div>
      ) : !selected ? (
        // Step 1 — search by name or symbol, pick a match.
        <div style={{ position: 'relative', maxWidth: 460 }}>
          <div className="metric-label" style={{ marginBottom: 4 }}>{t('Search by name or symbol')}</div>
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onFocus={() => { setFocused(true); if (results.length) setShowResults(true); }}
            // Delay so a click on a result registers before the dropdown/indicator hides.
            onBlur={() => setTimeout(() => { setFocused(false); setShowResults(false); }, 150)}
            onKeyDown={onSearchKeyDown}
            placeholder={t('e.g. Apple, Tesla, Samsung, ISRG…')}
            style={{ ...field, width: '100%' }}
          />
          {focused && searching && <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 4 }}>{t('Searching…')}</div>}
          {showResults && results.length > 0 && (
            <div style={{ position: 'absolute', zIndex: 10, left: 0, right: 0, marginTop: 4, background: 'var(--panel-2)', border: '1px solid var(--border)', borderRadius: 6, maxHeight: 280, overflowY: 'auto', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
              {results.map((r, i) => (
                <button
                  key={r.symbol}
                  type="button"
                  ref={i === highlight ? activeRef : null}
                  onClick={() => choose(r)}
                  onMouseEnter={() => setHighlight(i)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left', background: i === highlight ? 'var(--panel)' : 'transparent', border: 'none', borderBottom: '1px solid var(--border)', color: 'var(--text)', padding: '8px 10px', cursor: 'pointer' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                  <span style={{ flexShrink: 0, fontSize: 11, color: 'var(--text-dim)' }}>{r.symbol} · {r.exchange}</span>
                </button>
              ))}
            </div>
          )}
          {showResults && !searching && query.trim().length >= 2 && results.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>{t('Not found in the US or Korean markets.')}</div>
          )}
        </div>
      ) : (
        // Step 2 — chosen stock: enter volume and (optional) custom price.
        <form onSubmit={submit} style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <Labeled label="Selected">
            <div style={{ ...field, minWidth: 200 }}>
              <strong>{selected.symbol}</strong> <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>{selected.name}</span>
            </div>
          </Labeled>
          <Labeled label="Latest Close">
            <div style={{ ...field, minWidth: 110, color: meta ? 'var(--text)' : 'var(--text-dim)' }}>
              {metaLoading ? '…' : meta?.price != null ? `${fmtNum(meta.price)} ${meta.currency || ''}` : '—'}
            </div>
          </Labeled>
          <Labeled label="Volume (shares)">
            <input autoFocus type="number" min={0} step="any" value={shares} onChange={e => setShares(e.target.value)} placeholder="0" disabled={busy} style={{ ...field, width: 110 }} />
          </Labeled>
          <Labeled label="Price paid (per share)">
            <input type="number" min={0} step="any" value={price} onChange={e => setPrice(e.target.value)} placeholder={t('latest close')} disabled={busy} style={{ ...field, width: 130 }} />
          </Labeled>
          {/* Only meaningful when adding to a lot that already exists — otherwise the
              average is just the price paid, which the field above already sets. */}
          {existingLot && (
            <Labeled label={t('Avg cost after buy (now {v})', { v: fmtNum(existingLot.cost_price) })}>
              <input
                type="number" min={0} step="any" value={avgCost}
                onChange={e => setAvgCost(e.target.value)}
                placeholder={t('leave blank to compute')}
                title={t("Set the lot's average cost directly — use your broker's figure instead of letting it fall out of the individual buy prices.")}
                disabled={busy}
                style={{ ...field, width: 150 }}
              />
            </Labeled>
          )}
          <Labeled label="Account (optional)">
            <AccountInput value={account} onChange={setAccount} accounts={accounts} disabled={busy} />
          </Labeled>
          <Labeled label="Trade date">
            <input
              type="date" value={tradeDate} max={today()} onChange={e => setTradeDate(e.target.value)} disabled={busy}
              title={t('The day you bought. Dividends count only for shares held before each ex-dividend date.')}
              style={{ ...field, width: 150 }}
            />
          </Labeled>
          <button className="btn" type="submit" disabled={busy || !(Number(shares) > 0)}>
            {busy ? t('Adding…') : t('Add holding')}
          </button>
          <button className="btn ghost" type="button" onClick={clearSelection} disabled={busy}>{t('Change')}</button>
          {ok && <span style={{ fontSize: 12, color: 'var(--green)' }}>{ok}</span>}
          {err && <span style={{ fontSize: 12, color: 'var(--red)' }}>{t('Error: {err}', { err })}</span>}
        </form>
      )}
      <p style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 0, marginTop: 12, lineHeight: 1.6 }}>
        {isKo() ? (
          <>
            회사 이름이나 심볼로 검색해 선택하세요. <strong style={{ color: 'var(--text)' }}>매입가</strong>는 최근 종가로 자동 입력됩니다 — 그대로 두면 이를 매입 원가로 쓰고,
            실제로 지불한 가격이 있으면 입력하세요. <strong style={{ color: 'var(--text)' }}>계좌</strong>를 쓰면 같은 종목을 여러 번(예: 증권사 계좌별로) 보유할 수 있습니다.
            같은 종목 + 같은 계좌는 기존 보유분에 더해집니다. 이미 보유한 종목을 추가할 때는 <strong style={{ color: 'var(--text)' }}>매수 후 평균 단가</strong>에 증권사가 보여주는
            평균 단가를 직접 입력할 수 있습니다 — 비워 두면 자동으로 계산됩니다. 나중에 보유 종목 표의 <strong style={{ color: 'var(--text)' }}>원가</strong> 칸을 더블클릭해 평균 단가를
            고칠 수도 있습니다. 새 종목은 자동으로 추적되고 약 5년치 가격이 백필되어 수익률이 계산됩니다.
          </>
        ) : (
          <>
            Search a company by name or symbol and pick a match. <strong style={{ color: 'var(--text)' }}>Price paid</strong> auto-fills with the
            latest close — leave it to use that as your cost basis, or enter what you actually paid. Use <strong style={{ color: 'var(--text)' }}>Account</strong> to
            hold the same ticker more than once (e.g. across brokerage accounts); same ticker + same account adds to the existing lot. When
            you're adding to a lot you already hold, <strong style={{ color: 'var(--text)' }}>Avg cost after buy</strong> lets you type your broker's
            average directly instead of letting it fall out of the individual buy prices — or leave it blank and it's computed for you. You can
            also correct any average later by double-clicking the <strong style={{ color: 'var(--text)' }}>Cost</strong> cell in the Holdings table. New
            tickers are auto-tracked and backfilled (~5y) so returns work.
          </>
        )}
      </p>
    </div>
  );
}

function Labeled({ label, children }) {
  return (
    <div>
      <div className="metric-label" style={{ marginBottom: 4 }}>{t(label)}</div>
      {children}
    </div>
  );
}

// Account combobox: type freely (creating a new account) or pick from the portfolio's
// existing accounts in a theme-styled dropdown (native <datalist> renders unreadable on dark).
function AccountInput({ value, onChange, accounts = [], disabled }) {
  const [open, setOpen] = useState(false);
  const matches = accounts.filter(a => a.toLowerCase().includes((value || '').toLowerCase()));
  return (
    <div style={{ position: 'relative', width: 160 }}>
      <input
        type="text" value={value} maxLength={64} disabled={disabled}
        onChange={e => onChange(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={t('Pick or type new…')}
        style={{ ...field, width: '100%' }}
      />
      {open && matches.length > 0 && (
        <div style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, marginTop: 4, background: 'var(--panel-2)', border: '1px solid var(--border)', borderRadius: 6, maxHeight: 200, overflowY: 'auto', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
          {matches.map(a => (
            <button
              key={a} type="button"
              onClick={() => { onChange(a); setOpen(false); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', borderBottom: '1px solid var(--border)', color: 'var(--text)', padding: '6px 8px', cursor: 'pointer', fontSize: 13 }}
            >
              {a}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Add a cash equivalent (USD/KRW) as a holding. Same currency + same account edits
// the existing balance; amounts are valued 1:1 and counted in totals, weights, and
// the value chart (but excluded from return/risk analytics).
function AddCashForm({ portfolioId, onAdded, embedded, accounts = [] }) {
  const [currency, setCurrency] = useState('USD');
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const submit = async (e) => {
    e?.preventDefault();
    const amt = Number(amount);
    if (!(amt > 0)) { setErr(t('Enter a positive amount')); return; }
    setBusy(true); setErr(null); setOk(null);
    try {
      const r = await api.addCash(portfolioId, { currency, amount: amt, account: account.trim() || undefined });
      setOk(t('Added {amount} cash', { amount: `${fmtNum(r.amount, 0)} ${r.currency}${r.account ? ` (${r.account})` : ''}` }));
      setAmount(''); setAccount('');
      onAdded?.();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? '' : 'panel'} style={embedded ? { marginBottom: 4 } : undefined}>
      <h2 style={{ marginTop: 0 }}>{t('Add Cash')}</h2>
      <form onSubmit={submit} style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <Labeled label="Currency">
          <select value={currency} onChange={e => setCurrency(e.target.value)} disabled={busy} style={{ ...field, width: 100 }}>
            {CASH_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </Labeled>
        <Labeled label="Amount">
          <input autoFocus={!embedded} type="number" min={0} step="any" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" disabled={busy} style={{ ...field, width: 140 }} />
        </Labeled>
        <Labeled label="Account (optional)">
          <AccountInput value={account} onChange={setAccount} accounts={accounts} disabled={busy} />
        </Labeled>
        <button className="btn" type="submit" disabled={busy || !(Number(amount) > 0)}>
          {busy ? t('Adding…') : t('Add cash')}
        </button>
        {ok && <span style={{ fontSize: 12, color: 'var(--green)' }}>{ok}</span>}
        {err && <span style={{ fontSize: 12, color: 'var(--red)' }}>{t('Error: {err}', { err })}</span>}
      </form>
      <p style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 0, marginTop: 12, lineHeight: 1.6 }}>
        {isKo() ? (
          <>
            현금은 해당 통화 기준 1:1로 평가되며 <strong style={{ color: 'var(--text)' }}>평가액</strong>과 비중에 포함됩니다. 나중에 보유 종목 표에서 금액을 더블클릭해
            잔액을 조정할 수 있습니다. 같은 통화 + 같은 계좌는 기존 잔액을 갱신합니다. 수익률/위험 분석에서는 현금을 제외합니다.
          </>
        ) : (
          <>
            Cash is valued 1:1 in its currency and counts toward <strong style={{ color: 'var(--text)' }}>Market Value</strong> and
            weights. Adjust a balance later by double-clicking its amount in the Holdings table; same currency + same account updates the
            existing balance. Return/risk analytics exclude cash.
          </>
        )}
      </p>
    </div>
  );
}
