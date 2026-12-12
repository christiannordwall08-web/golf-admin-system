import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Card } from "./card";

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  href,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: LucideIcon;
  /** Gör hela kortet till en länk dit man kan göra något åt siffran (inga "döda" kort). */
  href?: string;
}) {
  const card = (
    <Card className={cn("p-5", href && "transition-colors hover:bg-brand-50/50")}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink-muted">{label}</p>
        {Icon ? (
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
            <Icon className="size-[18px]" aria-hidden />
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-3xl font-semibold tracking-tight text-ink tabular-nums">{value}</p>
      {hint ? <p className="mt-1 text-xs text-ink-muted">{hint}</p> : null}
    </Card>
  );
  return href ? (
    <Link href={href} className="block rounded-card focus-visible:outline-2 focus-visible:outline-offset-2">
      {card}
    </Link>
  ) : (
    card
  );
}
