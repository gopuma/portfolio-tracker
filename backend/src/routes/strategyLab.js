import express from 'express';
import { labHistory } from '../services/strategyLab.js';

export const strategyLabRouter = express.Router();

// GET /api/strategy-lab/history — the series the Strategy Lab simulates from.
strategyLabRouter.get('/history', async (_req, res, next) => {
  try { res.json(await labHistory()); } catch (e) { next(e); }
});
