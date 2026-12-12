"use client";

import { PortalError } from "@/components/layout/error-views";

export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <PortalError {...props} homeHref="/golfshop" homeLabel="Till Start" />;
}
