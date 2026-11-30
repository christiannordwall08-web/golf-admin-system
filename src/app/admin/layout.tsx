import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { NAV_BY_ROLE } from "@/components/layout/nav-config";
import { mustSetUpTwoFactor, requireAdminArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { countMyUnread } from "@/server/services/notifications";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await requireAdminArea();
  // Kräver systemet tvåfaktor av alla administratörer kommer man bara åt Mitt konto tills den är påslagen.
  if (mustSetUpTwoFactor(session) && (await headers()).get("x-pathname") !== "/admin/konto") redirect("/admin/konto");
  const unread = await countMyUnread(getDb(), session.user.id);
  return (
    <AppShell
      user={{ displayName: session.user.displayName, roleLabel: "Admin" }}
      nav={NAV_BY_ROLE.ADMIN}
      previewCurrent="admin"
      notifications={{ href: "/admin/notiser", unread }}
    >
      {children}
    </AppShell>
  );
}
