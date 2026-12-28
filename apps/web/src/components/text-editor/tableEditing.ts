import type { TeakTranslator } from "@teak/shared/i18n";
import { englishTranslator } from "@/lib/englishTranslators";
import { type CellPlace, deleteTable, type Edit } from "./note/edits";
import {
  addColumn,
  addRow,
  deleteColumn,
  deleteRow,
} from "./note/tableChanges";

type TextEditorTranslator = TeakTranslator<"textEditor">;

const englishTextEditor = englishTranslator("textEditor");

export const MAX_TABLE_COLUMNS = 20;
export const MAX_TABLE_ROWS = 200;

/** What the options over a table do. */
export const tableEdits = {
  addColumnAfter: addColumn(true),
  addColumnBefore: addColumn(false),
  addRowAfter: addRow(true),
  addRowBefore: addRow(false),
  deleteColumn,
  deleteRow,
  deleteTable,
} satisfies Record<string, Edit>;

export type TableAction = keyof typeof tableEdits;

export interface TableActionState {
  action: TableAction;
  disabled?: string;
  label: string;
}

export function tableActions(
  table: CellPlace,
  t: TextEditorTranslator = englishTextEditor
): TableActionState[] {
  const columns = table.rows[0].children.length;
  const rowCap =
    table.rows.length < MAX_TABLE_ROWS
      ? undefined
      : t("table.rowLimit", { max: MAX_TABLE_ROWS });
  const columnCap =
    columns < MAX_TABLE_COLUMNS
      ? undefined
      : t("table.columnLimit", { max: MAX_TABLE_COLUMNS });
  return [
    {
      action: "addRowBefore",
      label: t("table.addRowAbove"),
      disabled:
        rowCap ?? (table.row === 0 ? t("table.headerRowFirst") : undefined),
    },
    {
      action: "addRowAfter",
      label: t("table.addRowBelow"),
      disabled: rowCap,
    },
    {
      action: "addColumnBefore",
      label: t("table.addColumnLeft"),
      disabled: columnCap,
    },
    {
      action: "addColumnAfter",
      label: t("table.addColumnRight"),
      disabled: columnCap,
    },
    {
      action: "deleteRow",
      label: t("table.deleteRow"),
      disabled: table.row === 0 ? t("table.headerRowKept") : undefined,
    },
    {
      action: "deleteColumn",
      label: t("table.deleteColumn"),
      disabled: columns === 1 ? t("table.lastColumn") : undefined,
    },
    { action: "deleteTable", label: t("table.deleteTable") },
  ];
}
