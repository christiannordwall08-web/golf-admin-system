"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { type SlipState, createLoginSlipAction } from "../actions";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Skriver ut lappen i ett eget litet fönster så att resten av sidan inte kommer med. */
function printSlip(slip: NonNullable<SlipState["slip"]>) {
  const w = window.open("", "_blank", "width=480,height=640");
  if (!w) return;
  w.document.write(
    `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>Inloggningslapp</title><style>body{font-family:system-ui,sans-serif;text-align:center;padding:32px}svg{width:280px;height:280px}h1{font-size:22px;margin:0 0 4px}p{margin:6px 0;font-size:15px}</style></head><body>` +
      `<h1>Hej ${escapeHtml(slip.firstName)}!</h1><p>Scanna med mobilkameran och tryck på Logga in.</p>${slip.svg}<p>Gäller en gång, till och med ${escapeHtml(slip.until)}.</p><p><b>Lämna inte lappen till någon annan.</b></p>` +
      `</body></html>`,
  );
  w.document.close();
  w.focus();
  w.print();
}

export function LoginSlipButton({ employeeId, name }: { employeeId: string; name: string }) {
  const [state, action, pending] = useActionState<SlipState, FormData>(createLoginSlipAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="employeeId" value={employeeId} />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        disabled={pending}
        onClick={(e) => {
          if (!window.confirm(`Skapa en inloggningslapp åt ${name}? En tidigare lapp slutar fungera.`)) e.preventDefault();
        }}
      >
        Inloggningslapp
      </Button>
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
      {state.slip ? (
        <Notice tone="success" title={`Lapp för ${state.slip.name}`}>
          <div className="mt-2 flex flex-col items-start gap-2">
            <div className="size-44 rounded bg-white p-2" dangerouslySetInnerHTML={{ __html: state.slip.svg }} />
            <p>Gäller en gång, till och med {state.slip.until}. Koden visas bara nu.</p>
            <Button type="button" size="sm" onClick={() => printSlip(state.slip!)}>Skriv ut</Button>
          </div>
        </Notice>
      ) : null}
    </form>
  );
}
