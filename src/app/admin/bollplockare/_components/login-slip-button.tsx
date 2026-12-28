"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { type SlipState, createLoginSlipAction } from "../actions";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function slipHtml(slip: NonNullable<SlipState["slip"]>): string {
  return (
    `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>Inloggningslapp</title><style>body{font-family:system-ui,sans-serif;text-align:center;padding:32px}svg{width:280px;height:280px}h1{font-size:22px;margin:0 0 4px}p{margin:6px 0;font-size:15px}</style></head><body>` +
    `<h1>Hej ${escapeHtml(slip.firstName)}!</h1><p>Scanna med mobilkameran och tryck på Logga in.</p>${slip.svg}<p>Ska du checka in? Scanna sedan skylten på rangen inom 15 minuter.</p><p>Gäller en gång, till och med ${escapeHtml(slip.until)}.</p><p><b>Lämna inte lappen till någon annan.</b></p>` +
    `</body></html>`
  );
}

/**
 * Skriver ut lappen så att resten av sidan inte kommer med: i ett eget litet fönster, eller (om webbläsaren blockerar
 * popup-fönster) i en dold ram på sidan. Returnerar false om ingen av vägarna gick.
 */
function printSlip(slip: NonNullable<SlipState["slip"]>): boolean {
  const w = window.open("", "_blank", "width=480,height=640");
  if (w) {
    w.document.write(slipHtml(slip));
    w.document.close();
    w.focus();
    w.print();
    return true;
  }
  try {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.position = "fixed";
    frame.style.width = "0";
    frame.style.height = "0";
    frame.style.border = "0";
    frame.onload = () => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      setTimeout(() => frame.remove(), 60_000);
    };
    frame.srcdoc = slipHtml(slip);
    document.body.appendChild(frame);
    return true;
  } catch {
    return false;
  }
}

export function LoginSlipButton({ employeeId, name }: { employeeId: string; name: string }) {
  const [state, action, pending] = useActionState<SlipState, FormData>(createLoginSlipAction, {});
  const [printFailed, setPrintFailed] = useState(false);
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
            <Button type="button" size="sm" onClick={() => setPrintFailed(!printSlip(state.slip!))}>Skriv ut</Button>
            {printFailed ? (
              <p role="alert" className="text-sm text-danger-700">
                Utskriften gick inte att öppna. Tillåt popup-fönster för sidan och tryck Skriv ut igen, eller skriv ut hela sidan (Ctrl/Cmd + P). Lämna inte sidan innan lappen är utskriven: koden visas bara nu.
              </p>
            ) : null}
          </div>
        </Notice>
      ) : null}
    </form>
  );
}
