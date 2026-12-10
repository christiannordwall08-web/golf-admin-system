import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { NAV_BY_ROLE } from "@/components/layout/nav-config";
import { requireAdminArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { countMyUnread } from "@/server/services/notifications";
import { getAvatarUrl } from "@/server/services/profile";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  // Kräver systemet tvåfaktor av alla administratörer kommer man bara åt Mitt konto tills den är påslagen. Kontrollen görs i
  // requireAdminArea(), som också varje adminsida anropar (layouten körs inte om vid navigering i appen).
  const session = await requireAdminArea();
  const unread = await countMyUnread(getDb(), session.user.id);
  return (
    <AppShell
      user={{ displayName: session.user.displayName, avatarUrl: await getAvatarUrl(getDb(), session.user.id), roleLabel: "Admin" }}
      nav={NAV_BY_ROLE.ADMIN}
      previewCurrent="admin"
      notifications={{ href: "/admin/notiser", unread }}
    >
      {children}
    </AppShell>
  );
}
