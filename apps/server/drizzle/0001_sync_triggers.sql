-- Change tracking for sync.
--
-- Every write to a table with a row_version column takes the next value of
-- one global sequence, plus the wall-clock time it was taken. Readers ask for
-- "rows after version N whose version is at least 20 seconds old", so a
-- transaction that took a low version but committed late is never skipped.
--
-- pos.sync_apply = on     set by a branch server while applying rows pulled
--                         from HQ: those rows get row_version 0 so they are
--                         not pushed straight back.
-- pos.sync_origin = <id>  set by HQ while applying rows pushed by a branch:
--                         stored in sync_origin so HQ does not send them back
--                         to the same branch.
CREATE SEQUENCE IF NOT EXISTS pos_sync_seq;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION pos_bump_row_version() RETURNS trigger AS $$
BEGIN
  IF current_setting('pos.sync_apply', true) = 'on' THEN
    NEW.row_version := 0;
    NEW.sync_origin := NULL;
  ELSE
    NEW.row_version := nextval('pos_sync_seq');
    NEW.sync_origin := NULLIF(current_setting('pos.sync_origin', true), '')::uuid;
  END IF;
  NEW.version_at := clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'row_version'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_row_version ON %I', t.table_name);
    EXECUTE format('CREATE TRIGGER trg_row_version BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION pos_bump_row_version()', t.table_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (row_version)', t.table_name || '_row_version_idx', t.table_name);
  END LOOP;
END $$;
--> statement-breakpoint
-- Fast product search at the till.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS product_name_trgm_idx ON product USING gin (name gin_trgm_ops);
