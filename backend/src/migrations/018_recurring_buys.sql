-- Recurring buys: a fixed amount of won invested every month on a set day (a payday savings
-- plan), split across a few US-listed securities by weight, whole shares only. Each
-- security has its own pot of dollars: its share of every month's money (and, with
-- reinvest_dividends, of every dividend after tax) goes into it, and whenever the pot holds
-- at least one share's price, whole shares are bought. What is left waits for the next
-- month or dividend. The daily job replays the plan over stored closes, dividends and KRW
-- per USD and books what is new (see services/recurringBuys.js); recurring_buy_fills
-- records each booked event so it is booked once. Turn a plan off with active = 0.

CREATE TABLE IF NOT EXISTS recurring_buys (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  portfolio_id        INT           NOT NULL,
  krw_amount          BIGINT        NOT NULL COMMENT 'won invested each month',
  allocation          VARCHAR(255)  NOT NULL COMMENT 'SYMBOL:weight, comma-separated; OLD>NEW@YYYY-MM-DD:weight switches a slot from a date, e.g. SCHD:5,QQQ>QQQM@2020-10-13:3,SGOV:2',
  day_of_month        TINYINT       NOT NULL COMMENT '1–31; a short month uses its last day',
  start_month         CHAR(7)       NOT NULL COMMENT 'YYYY-MM, the first month invested',
  reinvest_dividends  TINYINT(1)    NOT NULL DEFAULT 1,
  dividend_tax_pct    DECIMAL(5,2)  NOT NULL DEFAULT 15.00 COMMENT 'withheld from each dividend before it is reinvested',
  active              TINYINT(1)    NOT NULL DEFAULT 1,
  created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recurring_portfolio FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS recurring_buy_fills (
  plan_id     INT          NOT NULL,
  event_key   VARCHAR(40)  NOT NULL COMMENT 'M:YYYY-MM for a month, D:SYMBOL:YYYY-MM-DD for a dividend',
  trade_date  DATE         NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (plan_id, event_key),
  CONSTRAINT fk_fill_plan FOREIGN KEY (plan_id) REFERENCES recurring_buys(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
