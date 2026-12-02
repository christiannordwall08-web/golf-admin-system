import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { NAV_COMBINED } from "@/components/layout/nav-config";
import { CATEGORY_HOME, CATEGORY_LABEL, COMBINED_HOME } from "@/domain/roles";
import { requireCombinedEmployeeArea } from "@/server/auth/current-user";
import { getDb } from "@/server/db";
import { countMyUnread } from "@/server/services/notifications";
import { getAvatarUrl } from "@/server/services/profile";

/** Samlad vy för den som jobbar både i golfshopen och som bollplockare. */
export default async function Layout({ children }: { children: ReactNode }) {
  const session = await requireCombinedEmployeeArea();
  const areaLinks = [
    ...session.user.employments.map((e) => ({ href: CATEGORY_HOME[e.category], label: CATEGORY_LABEL[e.category], current: false })),
    { href: COMBINED_HOME, label: "Båda", current: true },
  ];
  const unread = await countMyUnread(getDb(), session.user.id);
  return (
    <AppShell
      notifications={{ href: "/anstalld/notiser", unread }}
      user={{ displayName: session.user.displayName, avatarUrl: await getAvatarUrl(getDb(), session.user.id), roleLabel: "Anställd · Golfshop och Bollplockare" }}
      nav={NAV_COMBINED}
      previewCurrent="alla"
      areaLinks={areaLinks}
      bottomNav
    >
      {children}
    </AppShell>
  );
}
