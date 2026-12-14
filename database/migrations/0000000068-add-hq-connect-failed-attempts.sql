-- Track failed confirmation attempts per connect code for @stacksjs/hq >= 0.75.803
ALTER TABLE hq_connect_codes ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
