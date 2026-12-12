import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { NAV_BY_ROLE } from "@/components/layout/nav-config";
import { TWO_FACTOR_SETUP_PATH, mustSetUpTwoFactor, requireAdminArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { countMyUnread } from "@/server/services/notifications";
import { getAvatarUrl } from "@/server/services/profile";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await requireAdminArea({ allowWithoutTwoFactor: true }); // sidorna kräver själva tvåfaktor; här släpps bara Mitt konto igenom
  // Kräver systemet tvåfaktor av alla administratörer kommer man bara åt Mitt konto tills den är påslagen.
  if (mustSetUpTwoFactor(session) && (await headers()).get("x-pathname") !== TWO_FACTOR_SETUP_PATH) redirect(TWO_FACTOR_SETUP_PATH);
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
