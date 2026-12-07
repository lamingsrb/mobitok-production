"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Language } from "@/lib/i18n";
import { readGuestOrderCancelHash } from "@/lib/customer-order-cancel-url";
import { requestWithDeadline } from "@/lib/request-deadline";
import styles from "./customer-order-cancel.module.css";

const copy = {
  sr: {
    title: "Otkaži porudžbinu",
    question: "Želiš li da otkažeš porudžbinu",
    confirm: "Potvrdi otkazivanje",
    keep: "Zadrži porudžbinu",
    pending: "Otkazujemo porudžbinu…",
    done: "Porudžbina je otkazana.",
    help: "Pomoć oko otkazivanja i povrata",
    unavailable: "Porudžbinu više ne možeš da otkažeš direktno. Javi nam se i navedi broj porudžbine.",
    invalid: "Veza za otkazivanje nije važeća ili je istekla. Za pomoć nam navedi broj iz potvrde porudžbine.",
    limited: "Previše pokušaja. Sačekaj 15 minuta pa pokušaj ponovo.",
    signIn: "Prijava je istekla. Prijavi se ponovo pa pokušaj.",
    failed: "Nismo dobili potvrdu otkazivanja. Pokušaj ponovo ili nam se javi.",
    checking: "Proveravamo vezu za otkazivanje…",
    scope: "Direktno možeš da otkažeš porudžbinu dok još nije u obradi, ako se plaća pouzećem.",
    home: "Nazad u prodavnicu",
  },
  en: {
    title: "Cancel order",
    question: "Do you want to cancel order",
    confirm: "Confirm cancellation",
    keep: "Keep order",
    pending: "Cancelling your order…",
    done: "Your order has been cancelled.",
    help: "Help with cancellations and returns",
    unavailable: "This order can no longer be cancelled here. Contact us with your order reference.",
    invalid: "This cancellation link is invalid or has expired. For help, quote the reference in your order confirmation.",
    limited: "Too many attempts. Wait 15 minutes and try again.",
    signIn: "Your session has expired. Sign in and try again.",
    failed: "We couldn’t confirm the cancellation. Try again or contact us for help.",
    checking: "Checking your cancellation link…",
    scope: "Direct cancellation is available for cash-on-delivery orders that haven’t entered processing.",
    home: "Back to the store",
  },
} as const;

type Copy = typeof copy[Language];
type Failure = "unavailable" | "invalid" | "limited" | "signIn" | "failed";

function failureFor(status: number, guest: boolean): Failure {
  if (status === 409) return "unavailable";
  if (status === 429) return "limited";
  if (guest && [400, 401, 403, 404, 410].includes(status)) return "invalid";
  if (!guest && status === 401) return "signIn";
  if (!guest && status === 404) return "unavailable";
  return "failed";
}

function HelpLink({ text }: { text: Copy }) {
  return <a className={styles.help} href="/povrat-i-reklamacije">{text.help}</a>;
}

function CancelOrderForm({ reference, text, active, deactivate, confirm, guest = false }: {
  reference: string;
  text: Copy;
  active: boolean;
  deactivate?: ReactNode;
  confirm: () => Promise<void>;
  guest?: boolean;
}) {
  const promptId = useId();
  const initialAction = useRef<HTMLButtonElement>(null);
  const prompt = useRef<HTMLParagraphElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const requestActive = useRef(false);
  const [isOpen, setOpen] = useState(guest);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  useEffect(() => {
    if (done || failure) feedback.current?.focus();
    else if (isOpen && !guest) prompt.current?.focus();
  }, [done, failure, guest, isOpen]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active || requestActive.current) return;
    requestActive.current = true;
    setFailure(null);
    setBusy(true);
    try {
      await confirm();
      setDone(true);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : 0;
      const reason = failureFor(status, guest);
      setFailure(reason);
    } finally {
      requestActive.current = false;
      setBusy(false);
    }
  }

  const failureMessage = failure && <p ref={feedback} tabIndex={-1} className={styles.error} role="alert">{text[failure]}</p>;
  if (done) return <p ref={feedback} tabIndex={-1} role="status" className={styles.success}>{text.done}</p>;
  if (failure === "unavailable" || failure === "invalid") return <div className={styles.orderControls}>
    {failureMessage}{!guest && <HelpLink text={text} />}
  </div>;
  if (!active) return <>{deactivate}</>;

  return <div className={styles.orderControls}>
    {!guest && <button ref={initialAction} type="button" className={styles.reveal} aria-expanded={isOpen} onClick={() => {
      if (!busy) { setOpen(!isOpen); setFailure(null); }
    }}>{text.title}</button>}
    {isOpen && <form className={styles.confirm} aria-labelledby={promptId} aria-busy={busy} onSubmit={submit}>
      <p ref={prompt} id={promptId} tabIndex={-1}>{text.question} <strong>{reference}</strong>?</p>
      {failureMessage}
      <div className={styles.buttons}>
        <button type="submit" className={styles.confirmButton} disabled={busy}>{busy ? text.pending : text.confirm}</button>
        {!guest && <button type="button" className={styles.keepButton} disabled={busy} onClick={() => {
          setOpen(false);
          setFailure(null);
          initialAction.current?.focus();
        }}>{text.keep}</button>}
      </div>
    </form>}
  </div>;
}

export function AccountOrderCancel({ reference, allowed, inProgress, language, confirm }: {
  reference: string;
  allowed: boolean;
  inProgress: boolean;
  language: Language;
  confirm: () => Promise<void>;
}) {
  const text = copy[language];
  return <CancelOrderForm reference={reference} text={text} active={allowed} confirm={confirm}
    deactivate={inProgress ? <div className={styles.orderControls}><HelpLink text={text}/></div> : null} />;
}

export default function GuestOrderCancel() {
  const [language, setLanguage] = useState<Language>("sr");
  const [link, setLink] = useState<ReturnType<typeof readGuestOrderCancelHash> | undefined>(undefined);
  useEffect(() => {
    try { if (localStorage.getItem("phonex-language") === "en") setLanguage("en"); } catch {}
    const readLink = () => setLink(readGuestOrderCancelHash(window.location.hash));
    readLink();
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  const text = copy[language];
  return <main className={styles.page} lang={language === "sr" ? "sr-Latn" : "en"}>
    <section className={styles.panel} aria-labelledby="order-cancel-title">
      <span className={styles.brand}>MOBITOK</span>
      <h1 id="order-cancel-title">{text.title}</h1>
      {link === undefined ? <p role="status">{text.checking}</p> : !link ? <p className={styles.error} role="alert">{text.invalid}</p> : <>
        <p>{text.scope}</p>
        <CancelOrderForm key={link.reference} reference={link.reference} text={text} active guest confirm={async () => {
          await requestWithDeadline(async signal => {
            const response = await fetch("/api/orders/cancel", {
              method: "POST", headers: { "Content-Type": "application/json" }, signal,
              body: JSON.stringify(link), credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
            });
            if (!response.ok) throw Object.assign(new Error("Cancellation not confirmed"), { status: response.status });
            const data = await response.json();
            if (data?.status !== "cancelled") throw new Error("Cancellation not confirmed");
          });
          window.history.replaceState(window.history.state, "", window.location.pathname);
        }} />
      </>}
      <div className={styles.navigation}>
        <HelpLink text={text} />
        <a href="/" className={styles.help}>{text.home}</a>
      </div>
    </section>
  </main>;
}
