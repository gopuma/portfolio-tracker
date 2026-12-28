import { useEffect, useRef } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigationType } from 'react-router';
import PortfolioOverview from './components/PortfolioOverview.jsx';
import InstrumentDetail from './components/InstrumentDetail.jsx';
import PortfolioList from './components/PortfolioList.jsx';
import PortfolioDetail from './components/PortfolioDetail.jsx';
import PortfolioReview from './components/PortfolioReview.jsx';
import PredictionsPage from './components/PredictionsPage.jsx';
import AuditPage from './components/AuditPage.jsx';
import Research from './components/Research.jsx';
import StressTest from './components/StressTest.jsx';
import StrategyLab from './components/StrategyLab.jsx';
import Projection from './components/Projection.jsx';
import Spending from './components/Spending.jsx';
import { t, LanguageToggle } from './i18n.jsx';
import { ThemeToggle } from './theme.jsx';
import { SeasonToggle, SeasonLayer, useSeason } from './components/Season.jsx';

/**
 * Open every page at its top. The router keeps the window's scroll position across pages, so
 * a page reached from a link would otherwise open wherever the last one was scrolled to. Back
 * and Forward (POP) are left to the browser.
 */
function ScrollToTop() {
  const { pathname } = useLocation();
  const how = useNavigationType();
  useEffect(() => { if (how !== 'POP') window.scrollTo(0, 0); }, [pathname, how]);
  return null;
}

export default function App() {
  const linkClass = ({ isActive }) => (isActive ? 'active' : '');
  // The menu is sticky (styles.css): publish its height for whatever sticks below it.
  const header = useRef(null);
  const [season, setSeason] = useSeason();
  useEffect(() => {
    const el = header.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="app">
      <header className="header" ref={header}>
        <h1>{t('Portfolio Tracker')}</h1>
        <div className="header-right">
          <nav>
            <NavLink end to="/" className={linkClass}>
              {t('Overview')}
            </NavLink>
            <NavLink to="/portfolios" className={linkClass}>
              {t('Portfolios')}
            </NavLink>
            <NavLink to="/stress" className={linkClass}>
              {t('Stress Test')}
            </NavLink>
            <NavLink to="/strategy-lab" className={linkClass}>
              {t('Strategy Lab')}
            </NavLink>
            <NavLink to="/financial-independence" className={linkClass}>
              {t('Retirement Simulator')}
            </NavLink>
            <NavLink to="/spending" className={linkClass}>
              {t('Spending')}
            </NavLink>
            <NavLink to="/research" className={linkClass}>
              {t('Research')}
            </NavLink>
            <NavLink to="/predictions" className={linkClass}>
              {t('Predictions')}
            </NavLink>
            <NavLink to="/audit" className={linkClass}>
              {t('Audit')}
            </NavLink>
          </nav>
          <LanguageToggle />
          <ThemeToggle />
          <SeasonToggle state={season} onChange={setSeason} />
        </div>
      </header>
      <SeasonLayer state={season} />

      <ScrollToTop />
      <Routes>
        <Route path="/" element={<PortfolioOverview />} />
        <Route path="/instruments/:symbol" element={<InstrumentDetail />} />
        <Route path="/portfolios" element={<PortfolioList />} />
        <Route path="/portfolios/:id" element={<PortfolioDetail />} />
        <Route path="/portfolios/:id/review" element={<PortfolioReview />} />
        <Route path="/stress" element={<StressTest />} />
        <Route path="/strategy-lab" element={<StrategyLab />} />
        <Route path="/financial-independence" element={<Projection />} />
        {/* The page's old addresses, kept so bookmarks still work. */}
        <Route path="/retirement" element={<Navigate to="/financial-independence" replace />} />
        <Route path="/projection" element={<Navigate to="/financial-independence" replace />} />
        <Route path="/spending" element={<Spending />} />
        <Route path="/research" element={<Research />} />
        <Route path="/predictions" element={<PredictionsPage />} />
        <Route path="/audit" element={<AuditPage />} />
      </Routes>
    </div>
  );
}
