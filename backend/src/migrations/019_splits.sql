-- Stock splits, by the date they took effect: `ratio` new shares for each old one (3 for a
-- 3-for-1 split, 0.1 for a 1-for-10 reverse split). Filled from Yahoo's split events on every
-- price fetch, like dividends. Stored prices and dividends are already split-adjusted; this
-- says what a share actually cost on a past day (the adjusted close times every later split),
-- which the recurring-buy plans need to buy only whole shares.

CREATE TABLE IF NOT EXISTS splits (
  instrument_id INT NOT NULL,
  split_date    DATE NOT NULL,
  ratio         DECIMAL(18,8) NOT NULL COMMENT 'new shares per old share',
  PRIMARY KEY (instrument_id, split_date),
  CONSTRAINT fk_splits_instrument FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
