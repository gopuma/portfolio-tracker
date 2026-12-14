-- Fixed monthly costs that never reach a card statement (rent, utilities paid by transfer):
-- one row per rule, and the Spending page counts `amount` in every month from starts_on
-- through ends_on (or through the current month while ends_on is NULL). Months are 'YYYY-MM'.

CREATE TABLE IF NOT EXISTS spending_fixed (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  label      VARCHAR(64) NOT NULL,
  category   VARCHAR(16) NOT NULL,
  amount     INT         NOT NULL COMMENT 'KRW per month',
  starts_on  CHAR(7)     NOT NULL COMMENT 'YYYY-MM, the first month counted',
  ends_on    CHAR(7)     NULL     COMMENT 'YYYY-MM, the last month counted; NULL = ongoing',
  created_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
