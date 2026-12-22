import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export function SettingsPageIntro({ title }: { title: string }) {
  return (
    <h2 className="pb-6 text-[22px] leading-7 font-semibold tracking-tight">
      {title}
    </h2>
  );
}

export function SettingsGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-card divide-y overflow-hidden rounded-xl border",
        className
      )}
      data-slot="settings-group"
    >
      {children}
    </div>
  );
}

export function SettingsCaption({
  action,
  id,
  title,
}: {
  action?: ReactNode;
  id?: string;
  title?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1">
      {title ? (
        <h3
          className="text-muted-foreground text-[13px] leading-5 font-medium"
          id={id}
        >
          {title}
        </h3>
      ) : (
        <span />
      )}
      {action}
    </div>
  );
}

interface SettingsRowProps {
  action?: ReactNode;
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  id?: string;
  label: ReactNode;
  /** Renders the label as the group's heading, for `aria-labelledby`. */
  labelId?: string;
  tone?: "default" | "destructive";
}

export function SettingsRow({
  action,
  className,
  description,
  icon,
  id,
  label,
  labelId,
  tone = "default",
}: SettingsRowProps) {
  const labelClass = cn(
    "text-sm leading-5 font-normal",
    tone === "destructive" && "text-destructive"
  );
  return (
    <div
      className={cn(
        "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5",
        className
      )}
      data-slot="settings-row"
      id={id}
    >
      <div className="flex min-w-0 flex-1 basis-24 items-center gap-3">
        {icon}
        <div className="min-w-0 flex-1">
          {labelId ? (
            <h3 className={labelClass} id={labelId}>
              {label}
            </h3>
          ) : (
            <div className={labelClass}>{label}</div>
          )}
          {description ? (
            <div className="text-muted-foreground text-[13px] leading-5">
              {description}
            </div>
          ) : null}
        </div>
      </div>
      {action ? (
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          {action}
        </div>
      ) : null}
    </div>
  );
}

interface SettingsSectionProps {
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  description?: ReactNode;
  flush?: boolean;
  footer?: ReactNode;
  icon?: ReactNode;
  id: string;
  layout?: "row" | "list";
  title?: string;
  tone?: "default" | "destructive";
}

export function SettingsSection({
  action,
  children,
  className,
  description,
  flush = false,
  footer,
  icon,
  id,
  layout = "row",
  title,
  tone = "default",
}: SettingsSectionProps) {
  const titleId = `${id}-title`;
  let body: ReactNode = null;
  if (children) {
    body =
      flush || layout === "list" ? (
        children
      ) : (
        <div className="px-4 py-3">{children}</div>
      );
  }
  const foot = footer ? (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      {footer}
    </div>
  ) : null;
  return (
    <section
      aria-labelledby={title ? titleId : undefined}
      className={cn(
        "scroll-mt-20",
        layout === "list" && "space-y-2",
        className
      )}
      data-slot="settings-section"
      id={id}
    >
      {layout === "list" ? (
        <>
          {title || action ? (
            <SettingsCaption action={action} id={titleId} title={title} />
          ) : null}
          <SettingsGroup>
            {body}
            {foot}
          </SettingsGroup>
        </>
      ) : (
        <SettingsGroup>
          {title ? (
            <SettingsRow
              action={action}
              description={description}
              icon={icon}
              label={title}
              labelId={titleId}
              tone={tone}
            />
          ) : null}
          {body}
          {foot}
        </SettingsGroup>
      )}
    </section>
  );
}

export function SettingsStack({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-7">{children}</div>;
}
