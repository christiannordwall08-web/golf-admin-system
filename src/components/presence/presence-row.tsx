"use client";

import { useActionState, useState } from "react";
import { presenceAction } from "@/app/admin/bollplockare/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";

type FormState = { error?: string; ok?: string };

/** En rad i vittneskontrollen: namn, incheckad sedan, och knapparna Stämmer / Saknas (Saknas kräver en kort förklaring). */
export function PresenceRow({ entryId, name, since, active, status, byName, note }: { entryId: string; name: string; since: string; active: boolean; status: "OK" | "MISSING" | null; byName: string | null; note: string | null }) {
  const [state, action] = useActionState<FormState, FormData>(presenceAction, {});
  const [asking, setAsking] = useState(false);
  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <b>{name}</b>
        <span className="text-ink-muted">{active ? `incheckad sedan ${since}` : `checkade ut (in ${since})`}</span>
        {status === "OK" ? <Badge tone="success">Bekräftad{byName ? ` av ${byName}` : ""}</Badge> : null}
        {status === "MISSING" ? <Badge tone="danger">Ifrågasatt{byName ? ` av ${byName}` : ""}{note ? `: ${note}` : ""}</Badge> : null}
      </div>
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="success">{state.ok}</Notice> : null}
      {active ? (
        <form action={action} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="entryId" value={entryId} />
          {asking ? (
            <>
              <Input name="note" required minLength={3} maxLength={200} placeholder="Vad ser du? (till exempel: finns inte på rangen)" className="h-9 max-w-xs flex-1 text-sm" aria-label="Förklaring" autoFocus />
              <Button type="submit" name="status" value="MISSING" size="sm" variant="danger">Skicka till admin</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>Avbryt</Button>
            </>
          ) : (
            <>
              <Button type="submit" name="status" value="OK" size="sm" variant="primary">Stämmer, hen är här</Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => setAsking(true)}>Saknas</Button>
            </>
          )}
        </form>
      ) : null}
    </li>
  );
}
