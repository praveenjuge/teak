import type { Id } from "@teak/api/appApi/model";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { FOLDER_COLORS, type FolderColor } from "@teak/shared/folders";
import { Effect } from "effect";
import { useRef, useState } from "react";
import {
  Ellipsis,
  Folder,
  FolderPlus,
  FolderSearch,
  Palette,
  Pencil,
  Plus,
  Trash,
} from "vadivam-react";
import { AppLink } from "@/components/AppLink";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  useSidebar,
} from "@/components/ui/sidebar";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { useAddCardsToFolder } from "@/hooks/useCardMutations";
import {
  useDeleteFolder,
  useRestoreFolder,
  useUpdateFolder,
} from "@/hooks/useFolderMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { bulkActionCopy } from "@/lib/bulkCardActions";
import { clipFolderName } from "@/lib/clipFolderName";
import { fire, useScoped } from "@/lib/scoped";
import { useFolders } from "../../hooks/useFolders";
import {
  CARD_DRAG_TYPE,
  FOLDER_ICON_CLASSES,
  type FolderSummary,
  folderColorLabel,
  folderPath,
  isCardDrag,
} from "../../lib/folders";
import { cn } from "../../lib/utils";
import { FolderDot } from "../folders/FolderDot";
import { FolderNameDialog } from "../lazyDialogs";
import { SidebarNewFolder } from "./SidebarNewFolder";

const SKELETON_WIDTHS = ["62%", "48%", "70%"];

const folderSkeletonRows = SKELETON_WIDTHS.map((width) => (
  <SidebarMenuItem key={width}>
    <SidebarMenuSkeleton showIcon width={width} />
  </SidebarMenuItem>
));

export function SidebarFoldersSkeleton() {
  const t = useTranslations("sidebar.folders");
  return (
    <SidebarGroup className="pt-3">
      <SidebarGroupLabel>{t("title")}</SidebarGroupLabel>
      <SidebarMenu>{folderSkeletonRows}</SidebarMenu>
    </SidebarGroup>
  );
}

interface SidebarFoldersProps {
  activeFolderId: string | null;
  onActiveFolderDeleted?: () => void;
  onNavigate?: () => void;
}

export function SidebarFolders({
  activeFolderId,
  onActiveFolderDeleted,
  onNavigate,
}: SidebarFoldersProps) {
  const t = useTranslations("sidebar.folders");
  const tFolders = useTranslations("lib.folders");
  const tBulk = useTranslations("lib.bulkCardActions");
  const tc = useTranslations("common");
  const intlLocale = useIntlLocale();
  const errors = useServerErrors();
  const { isMobile, setOpenMobile, state } = useSidebar();
  const folders = useFolders();
  const [dialog, setDialog] = useState<{
    focusQuery?: boolean;
    folder: FolderSummary | null;
  } | null>(null);
  const [menuFolderId, setMenuFolderId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [dropFolderId, setDropFolderId] = useState<string | null>(null);

  const updateFolder = useUpdateFolder();
  const deleteFolder = useDeleteFolder();
  const restoreFolder = useRestoreFolder();
  const addCardsToFolder = useAddCardsToFolder();

  const dropCard = (folder: FolderSummary, cardId: string) =>
    addCardsToFolder({
      folderId: folder.id as Id<"folders">,
      cardIds: [cardId as string],
    }).pipe(
      Effect.match({
        onFailure: (error) =>
          toast.error(
            errors.message(error, bulkActionCopy.failed("addToFolder", tBulk))
          ),
        onSuccess: (result) => {
          if (result.folderLimitIds.length > 0) {
            toast.error(errors.byKey("folders.TOO_MANY_FOLDERS_ON_CARD"));
          } else if (result.failedIds.length > 0) {
            toast.error(bulkActionCopy.failed("addToFolder", tBulk));
          } else {
            toast.success(
              bulkActionCopy.done("addToFolder", 1, folder.name, tBulk)
            );
          }
        },
      })
    );

  const navigate = () => {
    onNavigate?.();
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const setColor = (folder: FolderSummary, color: FolderColor | null) => {
    fire(
      updateFolder({ folderId: folder.id, color }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            toast.error(errors.message(error, t("colorFailed")))
          )
        )
      )
    );
  };

  const restore = (folder: FolderSummary) => {
    fire(
      restoreFolder({ folderId: folder.id as Id<"folders"> }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            toast.error(errors.message(error, t("restoreFailed")))
          )
        )
      )
    );
  };

  const deleteNow = (folder: FolderSummary) =>
    deleteFolder({ folderId: folder.id }).pipe(
      Effect.match({
        onFailure: (error) =>
          toast.error(errors.message(error, t("deleteFailed"))),
        onSuccess: () =>
          toast.success(t("deleted", { name: clipFolderName(folder.name) }), {
            description: t("deletedDescription"),
            duration: UNDO_TOAST_DURATION_MS,
            id: `folder-delete-${folder.id}`,
            action: { label: tc("undo"), onClick: () => restore(folder) },
          }),
      })
    );

  // The folder open on screen is deleted only once the page has left it, so
  // it never shows "Folder not found" on the way out.
  const leftFolderRef = useRef<FolderSummary | null>(null);
  useScoped(() =>
    Effect.sync(() => {
      const leftFolder = leftFolderRef.current;
      if (leftFolder && leftFolder.id !== activeFolderId) {
        leftFolderRef.current = null;
        fire(deleteNow(leftFolder));
      }
    })
  );

  const remove = (folder: FolderSummary) => {
    if (folder.id === activeFolderId && onActiveFolderDeleted) {
      leftFolderRef.current = folder;
      onActiveFolderDeleted();
      return;
    }
    fire(deleteNow(folder));
  };

  const openCreate = () => {
    // The collapsed rail has no room to type a name in.
    if (state === "collapsed" && !isMobile) {
      setDialog({ folder: null });
      return;
    }
    setIsCreating(true);
  };

  return (
    <SidebarGroup className="pt-3">
      <SidebarGroupLabel>{t("title")}</SidebarGroupLabel>
      {folders?.length !== 0 && (
        <SidebarGroupAction
          className="top-3.5"
          onClick={openCreate}
          title={t("newFolder")}
        >
          <Plus />
          <span className="sr-only">{t("newFolder")}</span>
        </SidebarGroupAction>
      )}
      <SidebarMenu>
        {folders === undefined && folderSkeletonRows}
        {folders?.length === 0 && !isCreating && (
          <SidebarMenuItem>
            <div className="border-sidebar-border mt-0.5 rounded-lg border border-dashed px-3 pt-2.5 pb-3 group-data-[collapsible=icon]:hidden">
              <p className="text-sidebar-foreground/55 text-[12px] leading-snug text-balance">
                {t("emptyHint")}
              </p>
              <button
                className="bg-sidebar-accent text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-border mt-2.5 inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium outline-hidden transition-colors focus-visible:ring-2 [&>svg]:size-3.5"
                onClick={openCreate}
                type="button"
              >
                <FolderPlus aria-hidden="true" />
                {t("newFolder")}
              </button>
            </div>
            <SidebarMenuButton
              aria-label={t("newFolder")}
              className="hidden group-data-[collapsible=icon]:flex"
              onClick={openCreate}
              tooltip={t("newFolder")}
            >
              <FolderPlus />
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
        {folders?.map((folder) => {
          const isActive = folder.id === activeFolderId;
          const isSmart = folder.kind === "smart";
          const FolderIcon = isSmart ? FolderSearch : Folder;
          const isDropTarget = dropFolderId === folder.id;
          return (
            <SidebarMenuItem
              key={folder.id}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuFolderId(folder.id);
              }}
              onDragLeave={(event) => {
                if (
                  !event.currentTarget.contains(event.relatedTarget as Node)
                ) {
                  setDropFolderId(null);
                }
              }}
              onDragOver={(event) => {
                if (isSmart || !isCardDrag(event.dataTransfer)) {
                  return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                setDropFolderId(folder.id);
              }}
              onDrop={(event) => {
                setDropFolderId(null);
                const cardId = event.dataTransfer.getData(CARD_DRAG_TYPE);
                if (isSmart || !cardId) {
                  return;
                }
                event.preventDefault();
                fire(dropCard(folder, cardId));
              }}
            >
              <SidebarMenuButton
                className={cn(
                  isDropTarget &&
                    "bg-sidebar-accent text-sidebar-accent-foreground ring-sidebar-ring ring-1"
                )}
                isActive={isActive}
                render={
                  <AppLink
                    aria-current={isActive ? "page" : undefined}
                    href={folderPath(folder.id)}
                    onClick={navigate}
                  >
                    {/* Wrapped, so the folder's color wins over the menu's icon style. */}
                    <span
                      aria-hidden="true"
                      className="flex size-3.5 shrink-0 items-center justify-center"
                    >
                      <FolderIcon
                        className={cn(
                          "size-3.5",
                          folder.color
                            ? FOLDER_ICON_CLASSES[folder.color]
                            : "text-sidebar-foreground opacity-55"
                        )}
                      />
                    </span>
                    <span dir="auto" title={folder.name}>
                      {folder.name}
                    </span>
                  </AppLink>
                }
                tooltip={
                  !isSmart && (folder.cardCount ?? 0) > 0
                    ? {
                        className: "flex items-center gap-2",
                        children: (
                          <>
                            <span dir="auto">{folder.name}</span>
                            <span className="tabular-nums opacity-60">
                              {(folder.cardCount ?? 0).toLocaleString(
                                intlLocale
                              )}
                            </span>
                          </>
                        ),
                      }
                    : folder.name
                }
              />
              {!isSmart && (folder.cardCount ?? 0) > 0 && (
                <SidebarMenuBadge className="transition-opacity not-pointer-fine:right-8 group-has-data-popup-open/menu-item:opacity-0 max-md:right-8 md:group-focus-within/menu-item:opacity-0 md:group-hover/menu-item:opacity-0">
                  {folder.cardCount ?? 0}
                </SidebarMenuBadge>
              )}
              <DropdownMenu
                onOpenChange={(open) =>
                  setMenuFolderId(open ? folder.id : null)
                }
                open={menuFolderId === folder.id}
              >
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuAction
                      aria-label={t("moreFor", { name: folder.name })}
                      showOnHover
                    >
                      <Ellipsis />
                    </SidebarMenuAction>
                  }
                />
                <DropdownMenuContent
                  align={isMobile ? "end" : "start"}
                  className="w-48"
                  side={isMobile ? "bottom" : "right"}
                >
                  <DropdownMenuItem onClick={() => setDialog({ folder })}>
                    <Pencil />
                    {isSmart ? t("renameItem") : t("editItem")}
                  </DropdownMenuItem>
                  {isSmart && (
                    <DropdownMenuItem
                      onClick={() => setDialog({ folder, focusQuery: true })}
                    >
                      <FolderSearch />
                      {t("editSearch")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Palette />
                      {t("color")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-40">
                      <DropdownMenuRadioGroup
                        onValueChange={(value) =>
                          setColor(
                            folder,
                            value === "none" ? null : (value as FolderColor)
                          )
                        }
                        value={folder.color ?? "none"}
                      >
                        <DropdownMenuRadioItem value="none">
                          <FolderDot />
                          {tFolders("colors.none")}
                        </DropdownMenuRadioItem>
                        {FOLDER_COLORS.map((color) => (
                          <DropdownMenuRadioItem key={color} value={color}>
                            <FolderDot color={color} />
                            {folderColorLabel(color, tFolders)}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      remove(folder);
                    }}
                    variant="destructive"
                  >
                    <Trash />
                    {tc("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          );
        })}
        {isCreating ? (
          <SidebarNewFolder
            folders={folders}
            onDone={() => setIsCreating(false)}
          />
        ) : null}
      </SidebarMenu>
      <FolderNameDialog
        focusQuery={dialog?.focusQuery}
        folder={dialog?.folder}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
          }
        }}
        open={dialog !== null}
      />
    </SidebarGroup>
  );
}
