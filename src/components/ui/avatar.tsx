import { cn } from "@/lib/utils";

/** Profilbild, eller initialer på en lugn färgplatta när bild saknas. Namnet kommer alltid från personalregistret. */
export function Avatar({ name, url, size = 40, className }: { name: string; url: string | null; size?: number; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element -- skyddad route, ingen bildoptimering
    <img src={url} alt="" width={size} height={size} style={style} className={cn("shrink-0 rounded-full bg-brand-50 object-cover ring-1 ring-line", className)} />
  ) : (
    <span aria-hidden style={style} className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-brand-100 font-semibold text-brand-800 ring-1 ring-line", className)}>{initials}</span>
  );
}
