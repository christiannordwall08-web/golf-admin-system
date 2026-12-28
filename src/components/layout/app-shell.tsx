import { Avatar } from "@/components/ui/avatar";
import { LogOut } from "lucide-react";
import type { ReactNode } from "react";
import { logoutAction } from "@/app/login/actions";
import { ConfirmSubmitButton } from "@/components/ui/confirm-submit-button";
import { Brand } from "./brand";
import { DevPreviewBar } from "./dev-preview-bar";
import type { PreviewMode } from "@/server/dev-preview";
import Link from "next/link";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { BottomNav } from "./bottom-nav";
import { MobileNav } from "./mobile-nav";
import type { NavItem } from "./nav-config";
import { NavLinks } from "./nav-links";

export type AreaLink = { href: string; label: string; current: boolean };

export function AppShell({
  user,
  nav,
  previewCurrent,
  areaLinks,
  notifications,
  bottomNav = false,
  children,
}: {
  user: { displayName: string; roleLabel: string; avatarUrl?: string | null };
  nav: NavItem[];
  /** Vilken panel som visas (för förhandsvisningens växlare). */
  previewCurrent: PreviewMode;
  /** Andra arbetsplatser personen har (t.ex. Golfshop och Bollplockare). Visas bara om det finns fler än en. */
  areaLinks?: AreaLink[];
  /** Klockan: sidan för mina notiser i den här panelen och antal olästa. */
  notifications?: { href: string; unread: number };
  /** Nedre navigering på mobil (för anställda som använder appen på telefon). */
  bottomNav?: boolean;
  children: ReactNode;
}) {
  const areaSwitch =
    areaLinks && areaLinks.length > 1 ? (
      <div className="mb-3">
        <p className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">Mina arbetsplatser</p>
        <div className="flex flex-wrap gap-1">
          {areaLinks.map((a) => (
            <Link
              key={a.href}
              href={a.href}
              aria-current={a.current ? "page" : undefined}
              className={
                // På telefon minst 44 px höga (samma som knapparna), i sidofältet kompakta.
                a.current
                  ? "inline-flex items-center rounded-full bg-brand-700 px-3 py-1 text-xs font-medium text-white max-lg:min-h-11 max-lg:px-4 max-lg:text-sm"
                  : "inline-flex items-center rounded-full border border-line px-3 py-1 text-xs font-medium text-ink-muted hover:bg-brand-50 max-lg:min-h-11 max-lg:px-4 max-lg:text-sm"
              }
            >
              {a.label}
            </Link>
          ))}
        </div>
      </div>
    ) : null;

  const signOut = (
    <form action={logoutAction}>
      <ConfirmSubmitButton variant="ghost" size="sm" confirmText="Vill du logga ut?">
        <LogOut className="size-4" aria-hidden />
        Logga ut
      </ConfirmSubmitButton>
    </form>
  );

  const userCard = (
    <div className="mb-2 flex items-center gap-2.5">
      <Avatar name={user.displayName} url={user.avatarUrl ?? null} size={36} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">{user.displayName}</p>
        <p className="text-xs text-ink-muted">{user.roleLabel}</p>
      </div>
    </div>
  );

  // Menyn på telefon får samma fot som sidofältet: arbetsplatser, vem som är inloggad och Logga ut.
  // Den är den enda vägen till arbetsplatsväxlaren när den nedre menyn används (där finns ingen menyknapp i sidhuvudet).
  const mobileMenuFooter = (
    <>
      {areaSwitch}
      {userCard}
      {signOut}
    </>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] print:block">
      <DevPreviewBar current={previewCurrent} />
      <aside className="sticky top-0 hidden print:hidden h-dvh flex-col gap-6 border-r border-line bg-white p-4 lg:flex">
        <div className="flex items-center justify-between gap-2">
          <Brand className="px-1 pt-1" />
          {notifications ? <NotificationBell {...notifications} /> : null}
        </div>
        <div className="flex-1 overflow-y-auto">
          <NavLinks items={nav} />
        </div>
        <div className="border-t border-line pt-4">
          {areaSwitch}
          {userCard}
          {signOut}
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 print:hidden items-center gap-2 border-b border-line bg-white/90 px-3 backdrop-blur lg:hidden">
          <MobileNav items={nav} extra={mobileMenuFooter} hideButton={bottomNav} />
          <Brand className="flex-1" />
          {notifications ? <NotificationBell {...notifications} /> : null}
          {signOut}
        </header>
        <main className={`flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-9${bottomNav ? " max-lg:pb-24" : ""}`}>
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
        {bottomNav ? <BottomNav items={nav} /> : null}
      </div>
    </div>
  );
}
