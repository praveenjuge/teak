import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";
import { stripItemClass } from "./stripItem";

/**
 * Drag to reorder for the pinned strip. dnd-kit is loaded after the page
 * shows (PinnedStrip.tsx), so it stays out of the first load; Alt+Arrow keys
 * work without it.
 */

const SILENT: Announcements = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
};

export function SortableStrip({
  children,
  ids,
  onDrop,
}: {
  children: ReactNode;
  ids: string[];
  onDrop: (activeId: string, overId: string) => void;
}) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    })
  );
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) {
      onDrop(String(active.id), String(over.id));
    }
  };
  return (
    <DndContext
      accessibility={{ announcements: SILENT }}
      collisionDetection={closestCenter}
      // dnd-kit stops the click that ends a drag, so a drop never opens
      // the card under the pointer.
      onDragEnd={handleDragEnd}
      sensors={sensors}
    >
      <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

export function SortableItem({
  children,
  id,
}: {
  children: ReactNode;
  id: string;
}) {
  const { isDragging, listeners, setNodeRef, transform, transition } =
    useSortable({ id });
  return (
    <li
      className={stripItemClass(isDragging)}
      data-pinned-card-id={id}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
    >
      {children}
    </li>
  );
}
