import {
  type CellPlace,
  type Edit,
  type NoteState,
  cellAt,
  cellLeaf,
  cellsOf,
  endOf,
  stateAt,
} from "./edits";
import {
  type Blocks,
  type Group,
  isGroup,
  newId,
  paragraph,
  pathTo,
  replaceBlock,
} from "./note";

/** Adding, removing and moving between the rows and columns of a table. */

const withRows = (state: NoteState, table: Group, rows: readonly Group[]) =>
  replaceBlock(state.blocks, table.id, () => [{ ...table, children: rows }]);

const emptyCell = (header: boolean): Group => ({
  children: [paragraph()],
  header,
  id: newId(),
  type: "cell",
});

const caretInCell = (
  blocks: Blocks,
  table: number,
  row: number,
  column: number
) => {
  const found = pathTo(blocks, table).at(-1);
  if (!(found && isGroup(found))) {
    return null;
  }
  const rows = found.children.filter(isGroup);
  const cells = cellsOf(rows[Math.min(row, rows.length - 1)]);
  return stateAt(
    blocks,
    endOf(cellLeaf(cells[Math.min(column, cells.length - 1)]))
  );
};

const inTable =
  (edit: (state: NoteState, place: CellPlace) => NoteState | null): Edit =>
  (state) => {
    const place = cellAt(state.blocks, state.head.leaf);
    return place && edit(state, place);
  };

/** The caret stays in its cell, beside what was added. */
export const addRow = (below: boolean): Edit =>
  inTable((state, { row, rows, table }) => {
    const at = below ? row + 1 : Math.max(1, row);
    const added: Group = {
      children: cellsOf(rows[0]).map(() => emptyCell(false)),
      id: newId(),
      type: "row",
    };
    const blocks = withRows(state, table, rows.toSpliced(at, 0, added));
    return { ...state, blocks };
  });

export const addColumn = (after: boolean): Edit =>
  inTable((state, { column, rows, table }) => {
    const at = after ? column + 1 : column;
    const blocks = withRows(
      state,
      table,
      rows.map((one, index) => ({
        ...one,
        children: one.children.toSpliced(at, 0, emptyCell(index === 0)),
      }))
    );
    return { ...state, blocks };
  });

export const deleteRow: Edit = inTable((state, { column, row, rows, table }) =>
  row === 0
    ? null
    : caretInCell(
        withRows(state, table, rows.toSpliced(row, 1)),
        table.id,
        row,
        column
      )
);

export const deleteColumn: Edit = inTable(
  (state, { column, row, rows, table }) =>
    cellsOf(rows[0]).length === 1
      ? null
      : caretInCell(
          withRows(
            state,
            table,
            rows.map((one) => ({
              ...one,
              children: one.children.toSpliced(column, 1),
            }))
          ),
          table.id,
          row,
          column
        )
);

const MOVES = { down: 0, next: 1, previous: -1 } as const;

/**
 * Moves the caret to another cell. Past the last row it adds one, up to
 * `maxRows`, where it stays put.
 */
export const moveInTable = (move: keyof typeof MOVES, maxRows: number): Edit =>
  inTable((state, { column, row, rows, table }) => {
    const columns = cellsOf(rows[0]).length;
    const step = column + MOVES[move];
    const to = {
      column: (step + columns) % columns,
      row: move === "down" ? row + 1 : row + Math.floor(step / columns),
    };
    if (to.row < 0 || (to.row >= rows.length && rows.length >= maxRows)) {
      return state;
    }
    if (to.row < rows.length) {
      const moved = caretInCell(state.blocks, table.id, to.row, to.column);
      // Tab chooses what is in the cell, to be typed over.
      return moved && move !== "down"
        ? { ...moved, anchor: { ...moved.anchor, offset: 0 } }
        : moved;
    }
    const added = addRow(true)(state);
    return added && caretInCell(added.blocks, table.id, to.row, to.column);
  });
