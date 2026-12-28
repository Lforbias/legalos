import type { LucideIcon } from "lucide-react";
import * as React from "react";
import { AccentTitle } from "@/components/ui/accent-title";

export function DepartmentHeader({
  title,
  description,
  actions,
}: {
  icon: LucideIcon;
  color: string;
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4 ">
      <div className="flex items-start gap-4">
        <div>
          <h1 className="text-[28px] font-medium leading-[1.1] tracking-[-0.04em] sm:text-[36px]"><AccentTitle>{title}</AccentTitle></h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted">{description}</p>
        </div>
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
