-- What the employer pays back: an item whose shop name contains `keyword` (case ignored) is
-- share_pct percent paid by the company. The Spending page can subtract that share from every
-- total, or show full amounts. Fixed monthly costs match on their name the same way.

CREATE TABLE IF NOT EXISTS spending_subsidy (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  keyword    VARCHAR(64) NOT NULL,
  share_pct  INT         NOT NULL COMMENT '1–100: the percentage the company pays',
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
