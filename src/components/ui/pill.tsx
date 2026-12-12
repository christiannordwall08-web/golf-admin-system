import { cn } from "@/lib/utils";

/**
 * Gemensamt utseende för filter- och flikknappar ("piller"): en storlek överallt, minst 44 px hög på telefon.
 * Använd med <Link> eller <button>, och sätt aria-current="page" (länkar) eller aria-pressed (knappar) på den valda.
 */
export function pillClass(active: boolean, className?: string): string {
  return cn(
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-full border px-4 text-sm font-medium max-lg:min-h-11",
    active ? "border-brand-700 bg-brand-700 text-white" : "border-field bg-white text-ink-muted hover:bg-brand-50",
    className,
  );
}
