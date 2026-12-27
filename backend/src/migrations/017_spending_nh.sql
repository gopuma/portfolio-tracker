-- The two-line card statement (승인일시 … 청구(예정)일) is NH Card's, not Hyundai Card's.
-- Relabel what was imported under 'hyundai'. Those rows are known by their approval number;
-- Hyundai Card's own statement (imported since) has none, so its rows are never touched and
-- this is safe to run again.

UPDATE spending SET source = 'nh' WHERE source = 'hyundai' AND source_ref REGEXP '^[0-9]+$';

ALTER TABLE spending MODIFY source VARCHAR(16) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'nh | hyundai | kb | naverpay (fixed costs live in spending_fixed)';
