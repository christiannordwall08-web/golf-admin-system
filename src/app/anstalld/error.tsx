"use client";

import { PortalError } from "@/components/layout/error-views";

export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <PortalError {...props} homeHref="/anstalld" homeLabel="Till Alla mina pass" />;
}
