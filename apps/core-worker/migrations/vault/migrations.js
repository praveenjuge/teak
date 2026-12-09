import m0000 from "./0000_vault_meta.sql";
import m0001 from "./0001_convex_vault_tables.sql";
import m0002 from "./0002_card_search_fts.sql";
import m0003 from "./0003_outbox_and_rate_limits.sql";
import m0004 from "./0004_vault_tasks.sql";
import m0005 from "./0005_drop_vault_tasks.sql";
import m0006 from "./0006_one_count_row.sql";
import m0007 from "./0007_counts_and_setup_from_rows.sql";
import m0008 from "./0008_tags_counted_from_rows.sql";
import m0009 from "./0009_vault_rows_without_owner.sql";
import m0010 from "./0010_locale_in_vault_meta.sql";
import m0011 from "./0011_imports_upload_through_sessions.sql";
import m0012 from "./0012_card_opened_at.sql";
import journal from "./meta/_journal.json";

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
    m0003,
    m0004,
    m0005,
    m0006,
    m0007,
    m0008,
    m0009,
    m0010,
    m0011,
    m0012,
  },
};
