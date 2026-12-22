"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, Copy, Printer, RefreshCw } from "lucide-react";
import { orderDateTime } from "./order-print";

type Api = <T>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;
type Action = "create" | "enable" | "revoke";
export type InboxState = {
  mode: "off" | "test" | "live";
  generation: string | null;
  tested_at: string | null;
  last_seen_at: string | null;
  last_result: string | null;
  pending: number;
  recent: { fiscal_number: string | null; status: string; updated_at: string }[];
};

const endpoint = "/api/admin/fiscal-inbox";
const address = "https://mobitok.rs/api/fiscal-inbox";
const username = "mobitok";
const modeText = { off: "Nije povezana", test: "Provera", live: "Aktivno" };
const messages = new Map([
  ["tested", "Proba je uspela. Probni račun nije sačuvan niti poslat."],
  ["invalid", "Proverite originalni PDF i čitljivost QR koda. Izaberite jedan račun do 2 MB sa celim QR kodom na jednoj strani."],
  ["unavailable", "Provera trenutno nije dostupna. Proverite vezu i poslednje prijeme."],
  ["queued", "PDF je primljen i čeka povezivanje sa porudžbinom."],
  ["duplicate", "Ovaj račun je već primljen. Proverite porudžbinu pre ponovnog slanja."],
  ["full", "Nema mesta za novi PDF. Proverite račune na čekanju."],
  ["expired", "Isteklo je vreme za povezivanje. Proverite broj računa na porudžbini."],
  ["review", "Proverite račun, iznos i vezu sa porudžbinom pre daljeg postupanja."],
  ["retry", "Sistem će ponoviti proveru. Sačekajte ishod."],
  ["submitted", "Pratite slanje mejla na porudžbini."],
]);
export const inboxMessage = (status: string) => messages.get(status) ?? "Proverite podatke prijema.";
const isIssue = (status: string) => ["invalid", "unavailable", "full", "expired", "review"].includes(status);
const confirmLabels = { create: "Zameni lozinku", enable: "Potvrdi uključivanje", revoke: "Potvrdi isključivanje" };

export function FiscalInbox({ api, state, onChange, folderActive }: {
  api: Api; state: InboxState | null; onChange: (state: InboxState) => void; folderActive: boolean;
}) {
  const id = useId();
  const controller = useRef<AbortController | null>(null);
  const password = useRef<{ generation: string; value: string } | null>(null);
  const [canCopy, setCanCopy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<{ action: Action; generation: string } | null>(null);
  const [busy, setBusy] = useState<"read" | Action | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const clear = useCallback(() => {
    password.current = null;
    setCanCopy(false);
    setNotice("");
    setConfirm(null);
  }, []);
  const request = useCallback(async (action: "read" | Action, generation?: string | null) => {
    if (controller.current || ((action === "enable" || action === "revoke") && !generation)) return;
    const task = new AbortController();
    controller.current = task;
    setBusy(action);
    if (action !== "read") clear();
    try {
      const result = await api<InboxState & { password?: string }>(endpoint, action === "read"
        ? { signal: task.signal }
        : { signal: task.signal, method: "POST", body: JSON.stringify(generation ? { action, generation } : { action }) });
      if (task.signal.aborted) return;
      const { password: issued, ...next } = result;
      if (!["off", "test", "live"].includes(next.mode) || (next.mode !== "off" && !next.generation) ||
          !Array.isArray(next.recent) || !Number.isInteger(next.pending)) throw new Error();
      if (password.current && (next.mode !== "test" || password.current.generation !== next.generation)) clear();
      setConfirm(previous => previous?.generation === next.generation &&
        (previous?.action !== "enable" || next.mode === "test") ? previous : null);
      if (action === "create" && next.mode === "test" && next.generation && issued) {
        password.current = { generation: next.generation, value: issued };
        setCanCopy(true);
      }
      setError("");
      onChange(next);
    } catch {
      if (!task.signal.aborted) setError(action === "read"
        ? "Ne mogu da proverim vezu sa kasom. Osvežite stanje."
        : "Izmena nije potvrđena. Osvežite stanje veze pre nove izmene.");
    } finally {
      if (controller.current === task) { controller.current = null; setBusy(null); }
    }
  }, [api, clear, onChange]);

  useEffect(() => {
    void request("read");
    function leave() {
      controller.current?.abort();
      clear();
      setExpanded(false);
    }
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      controller.current?.abort();
      controller.current = null;
      password.current = null;
    };
  }, [request, clear]);

  useEffect(() => {
    if (state?.mode !== "live" && !expanded) return;
    const refresh = () => { if (!document.hidden) void request("read"); };
    const timer = window.setInterval(refresh, expanded && state?.mode === "test" ? 6500 : 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [request, expanded, state?.mode]);

  async function copy(kind: "URL" | "Korisničko ime" | "Lozinka") {
    const value = kind === "URL" ? address : kind === "Korisničko ime" ? username : password.current?.value;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Kopirano · " + kind);
    } catch {
      setNotice("Pregledač je zaustavio kopiranje. Dozvolite pristup ostavi pa pokušajte ponovo.");
    }
  }
  const mode = state?.mode;
  const generation = state?.generation;
  const changing = !!busy && busy !== "read";
  const tested = mode === "test" && !!state?.tested_at;
  const result = state?.last_result;
  const action = generation && generation === confirm?.generation ? confirm.action : null;
  const canEnable = tested && !folderActive;
  return (
    <section aria-label="Direktna veza sa kasom" className="finbox">
      <div className="finbox-head">
        <div>
          <h4><Printer size={17} aria-hidden="true" /> Direktno iz kase
            <span className="finbox-pill" data-mode={mode} role="status">{mode ? modeText[mode] : error ? "Nepoznato" : "Učitavanje…"}</span>
          </h4>
          <p>{mode === "live" ? "Novi PDF računi stižu preko PDFCreator-a i kad je admin zatvoren."
            : mode === "test" ? "Provera prijema preko PDFCreator-a. Kupcima se ne šalje mejl."
            : "Povežite PDFCreator za automatsko slanje bez fascikle i otvorenog admina."}</p>
          {state && mode !== "off" && <small>Poslednji kontakt · {state.last_seen_at ? orderDateTime(state.last_seen_at) : "Čeka se PDF"}
            {mode === "live" && " · Na čekanju " + state.pending}</small>}
        </div>
        <button type="button" className="button button-light" aria-expanded={expanded} aria-controls={id} disabled={changing} onClick={() => {
          if (expanded) clear();
          else void request("read");
          setExpanded(!expanded);
        }}>{expanded ? "Zatvori podešavanja" : "Podesi vezu"} <ChevronDown size={15} aria-hidden="true" /></button>
      </div>
      {error && <p className="fmail-warning" role="alert">{error}</p>}
      {!expanded && result && isIssue(result) && <p className="fmail-warning">{inboxMessage(result)}</p>}
      {expanded && <div className="finbox-body" id={id}>
        {state && mode !== "live" && <ol className="finbox-steps">
          <li>
            <h5>1. Pripremite štampač</h5>
            <p>Na računaru sa kasom napravite poseban profil u PDFCreator-u samo za internet račune MOBITOK-a.
              Proverite da li vaše izdanje ima <strong>Actions → Send → HTTP</strong>.</p>
            {folderActive && <p className="fmail-warning">Prvo zaustavite praćenje fascikle za račune.</p>}
            {mode === "off" && <button type="button" className="button button-dark" disabled={!!busy || !!error || folderActive}
              onClick={() => void request("create")}>Napravi pristup za probu</button>}
          </li>
          <li>
            <h5>2. Povežite profil</h5>
            <p>U polje za adresu unesite HTTPS adresu. Uključite <strong>Basic Authentication</strong> i unesite podatke ispod.
              Sačuvajte profil. Isključite posebno slanje mejla iz štampača da kupac ne dobije dva računa.</p>
            {mode === "test" && <div className="finbox-keys">
              {(["URL", "Korisničko ime", "Lozinka"] as const).map(label =>
                <div key={label}>
                  <span>{label}<strong>{label === "URL" ? address : label === "Korisničko ime" ? username :
                    canCopy ? "••••••••••••" : "Dostupna samo pri izradi"}</strong></span>
                  {(label !== "Lozinka" || canCopy) &&
                    <button type="button" className="button button-light" aria-label={"Kopiraj · " + label} onClick={() => void copy(label)}>
                      <Copy size={15} aria-hidden="true" /> Kopiraj
                    </button>}
                </div>)}
              {notice && <small role="status">{notice}</small>}
              <small>{canCopy ? "Kopirajte lozinku pre zatvaranja podešavanja. Nalepite je samo u PDFCreator i očistite ostavu."
                : "Ako lozinku niste sačuvali u profilu, napravite novu."}</small>
            </div>}
          </li>
          <li>
            <h5>3. Proverite prijem</h5>
            <p>Preko tog profila pošaljite jedan originalni fiskalni račun u PDF-u sa čitljivim QR kodom.
              Za probu se PDF ne čuva i kupcu se ništa ne šalje.</p>
            {mode === "test" && <div aria-live="polite" className="finbox-test">
              {tested && <strong><CheckCircle2 size={16} aria-hidden="true" /> Uspešna proba · {orderDateTime(state.tested_at!)}</strong>}
              {!tested && !result && <strong>Čeka se probni PDF. Stanje se osvežava automatski.</strong>}
              {result && result !== "tested" && <p className={isIssue(result) ? "fmail-warning" : ""}>{inboxMessage(result)}</p>}
              {generation && <button type="button" className="button button-dark" disabled={!canEnable || !!busy || !!error}
                onClick={() => setConfirm({ action: "enable", generation })}>Uključi slanje iz kase</button>}
            </div>}
          </li>
        </ol>}
        {state && mode === "live" && <div className="finbox-recent">
          <h5>Poslednji prijemi</h5>
          <p>Broj fiskalnog računa povezuje PDF sa porudžbinom. Proverite status mejla na samoj porudžbini.</p>
          {!state.recent.length && <p>Još nema primljenih računa.</p>}
          {state.recent.map((row, index) => <div key={index}>
            <span><strong>{row.fiscal_number || "Bez potvrđenog broja"}</strong> · {orderDateTime(row.updated_at)}</span>
            <p className={isIssue(row.status) ? "fmail-warning" : ""}>{inboxMessage(row.status)}</p>
          </div>)}
          {result && <p className={isIssue(result) ? "fmail-warning" : ""}>Poslednji kontakt · {inboxMessage(result)}</p>}
        </div>}
        <details>
          <summary>Pomoć oko povezivanja</summary>
          <p>Proverite da li je u kasi izabran namenski profil PDFCreator-a sa HTTP slanjem, da li radi internet i da li su adresa i lozinka tačne.
            Ako nemate HTTP u svom izdanju, koristite ručni izbor PDF-a na porudžbini ili praćenje fascikle.</p>
          <p>Ako je QR kod odsečen ili mutan, sačuvajte isti račun u izvornoj veličini. Proverite da li se oko celog koda vidi bela ivica.</p>
          <p>Za svaki račun koristite samo jedan način slanja. Direktna veza radi i kada zatvorite admin.</p>
        </details>
        {action && generation ? (
          <div className="finbox-confirm" role="group" aria-label="Potvrda izmene veze">
            <p>{action === "enable" ? "Od sada će novi PDF računi nakon provere ići na mejl iz porudžbine. Probni PDF nije sačuvan. Proverite da je profil namenjen samo internet prodaji i da nema drugog slanja."
              : (action === "create" ? "Stara lozinka odmah prestaje da važi. Novu unesite u PDFCreator i ponovite probu."
                : "Isključićete direktno slanje i opozvati lozinku za ovu kasu.") +
                " PDF računi koji čekaju obradu biće uklonjeni (" + state?.pending + ")."}</p>
            <button type="button" className="button button-dark" disabled={!!busy || !!error || (action === "enable" && !canEnable)}
              onClick={() => void request(action, generation)}>{confirmLabels[action]}</button>
            <button type="button" className="button button-light" disabled={changing} onClick={() => setConfirm(null)}>Odustani</button>
          </div>
        ) : <div className="finbox-actions">
          <button type="button" className="button button-light" disabled={!!busy} onClick={() => void request("read")}>
            <RefreshCw size={15} aria-hidden="true" /> Osveži stanje
          </button>
          {generation && mode !== "off" && <>
            <button type="button" className="button button-light" disabled={!!busy || !!error || folderActive}
              onClick={() => setConfirm({ action: "create", generation })}>Nova lozinka</button>
            <button type="button" className="button button-light" disabled={!!busy || !!error}
              onClick={() => setConfirm({ action: "revoke", generation })}>Isključi vezu</button>
          </>}
        </div>}
      </div>}
    </section>
  );
}
