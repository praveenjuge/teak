import m0000 from "./0000_vault_meta.sql";
import m0001 from "./0001_convex_vault_tables.sql";
import m0002 from "./0002_card_search_fts.sql";
import journal from "./meta/_journal.json";

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
  },
};
