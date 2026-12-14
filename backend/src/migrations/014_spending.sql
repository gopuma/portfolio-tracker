-- Spending: one row per card or pay-app transaction, imported from statements (Hyundai Card
-- and Naver Pay pastes, KB Kookmin Card's .xls). Amounts are whole won: positive is money
-- out, negative money back (a refund, or card points credited to the bill). Cancelled and
-- never-billed approvals are kept for reference but left out of every total.
-- (source, source_ref) identifies a transaction within its statement, so importing the
-- same statement again stores nothing twice. No card numbers are stored.

CREATE TABLE IF NOT EXISTS spending (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  source          VARCHAR(16)  NOT NULL COMMENT 'hyundai | kb | naverpay',
  source_ref      VARCHAR(255) NOT NULL COMMENT 'approval number, or time|merchant|amount',
  spent_at        DATETIME     NOT NULL,
  merchant        VARCHAR(255) NOT NULL,
  amount          INT          NOT NULL COMMENT 'KRW; negative = refund or credit',
  discount        INT          NOT NULL DEFAULT 0 COMMENT 'instant card discount, KRW',
  kind            VARCHAR(8)   NOT NULL DEFAULT 'spend' COMMENT 'spend | refund | credit',
  status          VARCHAR(10)  NOT NULL DEFAULT 'ok' COMMENT 'ok | cancelled | unbilled',
  category        VARCHAR(16)  NOT NULL,
  category_locked TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = chosen on the page; re-imports keep it',
  merchant_type   VARCHAR(64)  NULL COMMENT 'the card company''s merchant type (업종)',
  pay_method      VARCHAR(32)  NULL,
  billed_on       DATE         NULL,
  note            VARCHAR(255) NULL,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_spending_source (source, source_ref),
  KEY idx_spending_date (spent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
