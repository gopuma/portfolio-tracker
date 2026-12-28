import express from 'express';
import { labHistory } from '../services/strategyLab.js';
import { labTickers, parseTickers } from '../services/labTickers.js';

export const strategyLabRouter = express.Router();

// GET /api/strategy-lab/history — the series the Strategy Lab simulates from.
strategyLabRouter.get('/history', async (_req, res, next) => {
  try { res.json(await labHistory()); } catch (e) { next(e); }
});

// GET /api/strategy-lab/tickers?symbols=QQQ,SCHD — any tickers' adjusted-close history for
// the portfolio simulation, loaded from Yahoo and cached the first time (see labTickers.js).
strategyLabRouter.get('/tickers', async (req, res, next) => {
  try {
    let tickers;
    try { tickers = parseTickers(req.query.symbols); } catch (e) { return res.status(400).json({ error: e.message }); }
    res.json(await labTickers(tickers));
  } catch (e) { next(e); }
});
