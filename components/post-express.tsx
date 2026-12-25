"use client";

import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ExternalLink, LoaderCircle, Truck } from "lucide-react";
import {
  belgradeDay, lastPostExpressDay, postExpressAddress, defaultPostExpressPreferences, postExpressErrorText, postExpressInput,
  postExpressStatusLabels, splitShipmentAddress, webExpressNew, webExpressPortal, wspPreferences, wspStatusLabels,
  type PostExpressLabel, type PostExpressPreferences, type PostExpressState,
} from "@/lib/post-express";
import { orderDateTime, PrintButton, rsd, type DispatchPrintData } from "./order-print";
import "./post-express.css";

type Api = <T>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;

export type PostStatusChange = (id: string, status: string, code: string | null) => void;

export default function PostExpressPreparation({
  api, orderId, version, dispatch, disabled, onStatus, knownStatus, weight, setWeight, onManualEntry, submitting, setSubmitting, onPrintLabel,
}: {
  onPrintLabel: (label: PostExpressLabel) => void;
  onStatus?: PostStatusChange;
  knownStatus?: string;
  weight: string;
  setWeight: Dispatch<SetStateAction<string>>;
  submitting: boolean;
  setSubmitting: (value: boolean) => void;
  onManualEntry: () => void;
  api: Api; orderId: string; version: number; dispatch: DispatchPrintData; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<PostExpressState | null>(null);
  const [error, setError] = useState("");
  const original = splitShipmentAddress(dispatch.address);
  const suggested = postExpressAddress(dispatch.city, original);
  const citySuggested = suggested.city !== dispatch.city;
  const [address, setAddress] = useState(suggested);
  const initialized = useRef<string | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const focusResult = useRef(false);
  const [date, setDate] = useState(belgradeDay);
  const [preferences, setPreferences] = useState(defaultPostExpressPreferences);
  const [save, setSave] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const endpoint = "/api/admin/post-express?orderId=" + encodeURIComponent(orderId);
  const status = state?.job?.status;
  const active = status === "queued" || status === "preparing" || status === "submitting";
  const code = active ? null : state?.job?.code ?? null;
  const direct = state?.transport === "wsp";
  useLayoutEffect(() => {
    if (status) onStatus?.(orderId, status, code);
  }, [status, code, onStatus, orderId]);
  useEffect(() => { setConfirmed(false); }, [weight]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setState(null);
    setConfirmed(false);
    setReviewNote("");
    setError("");
    void api<PostExpressState>(endpoint).then(data => {
      if (cancelled) return;
      setState(data);
      const retry = data.job?.status === "failed" && data.retry?.orderId === orderId && data.retry.version === version
        ? data.retry : undefined;
      const today = belgradeDay();
      // Ponovno otvaranje zadržava unos, ali izmenjeni račun za otkupninu uvek dolazi sa servera.
      const settings = JSON.stringify(data.preferences);
      if (initialized.current !== settings) {
        setPreferences(retry?.preferences ?? data.preferences);
        setSave(!retry);
      }
      const firstLoad = initialized.current === null;
      initialized.current = settings;
      if (!firstLoad) return;
      if (retry) setWeight(current => current || String(retry.weightGrams));
      setDate(retry && retry.date >= today ? retry.date : today);
      if (retry) {
        const { city, street, number, subnumber, apartment, addressNote } = retry;
        setAddress({ city, street, number, subnumber, apartment, addressNote });
      } else setAddress(postExpressAddress(dispatch.city, splitShipmentAddress(dispatch.address)));
    }).catch(err => {
      if (!cancelled) setError(err instanceof Error ? err.message : "Veza nije dostupna.");
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, endpoint, open, orderId, version, dispatch.city, dispatch.address, setWeight]);

  useEffect(() => {
    if (!open || !active) return;
    let cancelled = false;
    let timer: number;
    async function poll() {
      try {
        const data = await api<PostExpressState>(endpoint);
        if (!cancelled) { setState(data); setError(""); }
      } catch {
        if (!cancelled) setError("Osvežavanje statusa nije uspelo. Pokušavamo ponovo.");
      }
      if (!cancelled) timer = window.setTimeout(poll, 5000);
    }
    timer = window.setTimeout(poll, 5000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active, api, endpoint, open]);

  const updatePreference = <K extends keyof PostExpressPreferences>(name: K, value: PostExpressPreferences[K]) => {
    setPreferences(current => ({ ...current, [name]: value }));
    setConfirmed(false);
  };
  const body = postExpressInput.safeParse({
    orderId, version, ...address, weightGrams: /^\d{1,5}$/.test(weight) ? Number(weight) : 0, date,
    preferences: direct ? wspPreferences(preferences) : preferences, savePreferences: save,
  });
  const canQueue = !!state && (!status || (status === "failed" && !state.job?.portal_reference && !state.job?.tracking_number && code !== "uncertain"));
  const pendingReview = status === "review" || (status === "failed" && !canQueue);
  const lastStatus = knownStatus ?? status;
  const openLabel = lastStatus === "review" ? "Proveri zahtev" : lastStatus === "saved" ? "Otvori nacrt"
    : lastStatus === "failed" ? "Proveri podatke" : lastStatus ? "Prikaži obradu" : "Pripremi adresnicu";
  const missingBank = dispatch.collect > 0 && !preferences.bank;
  const today = belgradeDay();
  const lastDay = lastPostExpressDay(today);
  const invalidDate = date < today || date > lastDay;
  const field = body.error?.issues[0]?.path[0];
  const invalidField = field === "preferences" ? "Proverite uslugu, vreme preuzimanja, opis sadržine i format računa."
    : field === "weightGrams" ? "Unesite masu paketa u gramima od 1 do 50.000."
    : field === "city" || field === "street" ? "Unesite mesto i naziv ulice bez kućnog broja."
    : field === "number" ? "Unesite kućni broj ili BB. Slovo ide u Podbroj, a broj stana u Stan."
    : field === "addressNote" ? "Skratite napomenu za adresu na najviše 160 znakova."
    : field === "apartment" || field === "subnumber" ? "Podbroj i stan mogu imati po najviše devet znakova."
    : field === "date" || invalidDate ? "Izaberite današnji datum ili neki od narednih sedam dana."
    : !body.success ? "Proverite podatke za adresnicu." : "";
  const refreshing = loading || submitting;
  useLayoutEffect(() => {
    if (submitting || !focusResult.current) return;
    focusResult.current = false;
    const answer = result.current?.querySelector<HTMLElement>('[role="alert"], .post-express-status');
    if (!answer?.getClientRects().length) return;
    answer.focus({ preventScroll: true });
    answer.scrollIntoView({ block: "nearest" });
  }, [submitting, state, error]);

  async function queue(button: HTMLButtonElement) {
    if (invalidDate || !confirmed || missingBank || !body.success || !canQueue || refreshing || disabled) return;
    setSubmitting(true); setError(""); setConfirmed(false);
    try {
      setState(await api<PostExpressState>("/api/admin/post-express", {
        method: "POST", body: JSON.stringify(body.data),
      }));
    } catch (err) {
      // Ako je nestao odgovor, čitamo stanje bez ponavljanja zahteva.
      try {
        const latest = await api<PostExpressState>(endpoint);
        setState(latest);
        if (!latest.job || latest.job.status === "failed")
          setError(err instanceof Error ? err.message : "Zahtev nije potvrđen. Proverite status.");
      } catch {
        setState(null);
        setError("Nema potvrde. Ponovo otvorite Post Express i proverite zahteve pre novog unosa.");
      }
    } finally {
      // Ne vraćamo korisnika na odgovor ako je već prešao na drugi posao.
      const bounds = button.getBoundingClientRect();
      focusResult.current = bounds.bottom > 0 && bounds.top < window.innerHeight &&
        (document.activeElement === button || document.activeElement === document.body);
      setSubmitting(false);
    }
  }
  async function resolveReview() {
    if (submitting || disabled || reviewNote.trim().length < 12) return;
    setSubmitting(true); setError("");
    try {
      setState(await api<PostExpressState>("/api/admin/post-express", {
        method: "POST", body: JSON.stringify({action:"resolve_review",orderId,note:reviewNote.trim()}),
      }));
      setReviewNote("");
      setConfirmed(false);
    } catch (err) { setError(err instanceof Error ? err.message : "Provera nije sačuvana."); }
    finally { setSubmitting(false); }
  }
  return (
    <section className="post-express-box" aria-label="Post Express">
      <div className="post-express-title">
        <span><Truck size={18} aria-hidden="true" /> Post Express</span>
        <button type="button" data-open-post-express={orderId} className={open ? "button button-light" : "button button-dark"}
          disabled={submitting} onClick={() => setOpen(value => !value)} aria-expanded={open}>
          {open ? "Zatvori" : openLabel}
        </button>
      </div>
      {open && <div className="post-express-body" ref={result}>
        {loading && <p role="status">Učitavam podešavanja i stanje zahteva…</p>}
        {!!error && <p role="alert" tabIndex={-1} className="order-fulfillment-warning">{error}</p>}
        {state?.job && <div className="post-express-status" role="status" tabIndex={-1} data-status={pendingReview ? "review" : status}>
          <strong>{active && <LoaderCircle size={16} className="post-express-spinner" aria-hidden="true" />} {(direct || state.job.label ? wspStatusLabels : postExpressStatusLabels)[state.job.status]}</strong>
          <span><b>{dispatch.reference}</b> · {dispatch.recipient} · <time dateTime={state.job.updated_at}>{orderDateTime(state.job.updated_at)}</time></span>
          {state.job.portal_reference && !state.job.label && <span>{direct ? "Manifest" : "Broj zahteva"} {state.job.portal_reference}</span>}
          {state.job.tracking_number && <span>Broj pošiljke {state.job.tracking_number}</span>}
          {status === "saved" && !state.job.label && <span>Sačuvan je nacrt. Slanje zahteva i štampu adresnice završite u Web Express-u.</span>}
          {pendingReview && <span>Pošta nije potvrdila ishod. Proverite zahteve u pripremi i poslate zahteve po primaocu. Do tada nemojte praviti novi zahtev.</span>}
          {pendingReview && state.job.message && <span>{state.job.message}</span>}
          {canQueue && code && (state.job.message ? <span>Pošta javlja: {state.job.message}</span>
            : <span>{postExpressErrorText[code] || "Proverite stanje u portalu."}</span>)}
          {active && <span>Možete nastaviti rad. Status se osvežava automatski.</span>}
        </div>}
        {state?.job?.label && <div className="order-shipment-actions">
          <PrintButton label="Štampaj adresnicu" className="button button-dark" onClick={() => onPrintLabel(state.job!.label!)} />
        </div>}
        {state && !active && !canQueue && !state.job?.label && <div className="order-shipment-actions">
          <a className="button button-dark" href={webExpressPortal} target="_blank" rel="noopener noreferrer">
            Pregled zahteva kod Pošte <ExternalLink size={14} aria-hidden="true" />
          </a>
          <button className="button button-light" type="button" disabled={disabled || submitting} onClick={onManualEntry}>
            Imam broj sa adresnice
          </button>
        </div>}
        {state?.job?.status === "review" && !state.job.portal_reference && !state.job.tracking_number &&
          <details className="post-express-settings">
            <summary>Zahtev nije pronađen kod Pošte?</summary>
            <label className="post-express-review">Ako ste potvrdili da zahtev nije nastao, upišite šta ste proverili.
              <textarea className="field" minLength={12} maxLength={400} value={reviewNote} onChange={event => setReviewNote(event.target.value)} />
            </label>
            <button type="button" className="button button-light" disabled={disabled || submitting || reviewNote.trim().length < 12}
              onClick={() => void resolveReview()}>Potvrdi da zahtev ne postoji</button>
          </details>}
        {canQueue && <>
          <p><strong>{dispatch.recipient}</strong> · {dispatch.phone}<br />{dispatch.address}, {dispatch.postalCode} {dispatch.city}</p>
          {citySuggested && <p className="post-express-info">Pošta za Zvezdaru koristi naselje Beograd. Proverite mesto i opštinu u napomeni pre potvrde. Adresa kupca ostaje nepromenjena.</p>}
          {original.apartment && <p>Broj iza kose crte predložen je kao stan. Proverite da li je to stan ili podbroj.</p>}
          {state.retry?.version === version && state.retry.orderId === orderId && <p className="post-express-info">Vraćeni su podaci prethodnog pokušaja. Proverite datum i važeći račun za otkupninu pa ponovo potvrdite zahtev.</p>}
          <p className="post-express-amount">Otkupnina <strong>{rsd(dispatch.collect)}</strong></p>
          <div className="post-express-fields">
            <label>Mesto<input className="field" value={address.city} maxLength={100} onChange={e => { setAddress(a => ({ ...a, city: e.target.value })); setConfirmed(false); }} /></label>
            <label>Ulica<input className="field" value={address.street} maxLength={100} onChange={e => { setAddress(a => ({ ...a, street: e.target.value })); setConfirmed(false); }} /></label>
            <label>Broj<input className="field" value={address.number} maxLength={9} onChange={e => { setAddress(a => ({ ...a, number: e.target.value })); setConfirmed(false); }} /></label>
            <label>Podbroj<input className="field" value={address.subnumber} maxLength={9} onChange={e => { setAddress(a => ({ ...a, subnumber: e.target.value })); setConfirmed(false); }} /></label>
            <label>Stan<input className="field" value={address.apartment} maxLength={9} onChange={e => { setAddress(a => ({ ...a, apartment: e.target.value })); setConfirmed(false); }} /></label>
            <label>Napomena za adresu<input className="field" value={address.addressNote} maxLength={160} onChange={e => { setAddress(a => ({ ...a, addressNote: e.target.value })); setConfirmed(false); }} /></label>
            <label>Masa (g)<input className="field" inputMode="numeric" maxLength={5} value={weight} onChange={e => { setWeight(e.target.value); setConfirmed(false); }} /></label>
            <label>Datum predaje<input className="field" type="date" min={today} max={lastDay} value={date} onChange={e => { setDate(e.target.value); setConfirmed(false); }} /></label>
          </div>
          <details className="post-express-settings" open={!state.portalVerifiedAt || missingBank || field === "preferences"}>
            <summary>Usluga i podešavanja otkupnine</summary>
            <div className="post-express-fields">
              {!direct && <label>Usluga<select className="field" value={preferences.service} onChange={e => updatePreference("service", e.target.value as PostExpressPreferences["service"])}><option value="58">Danas za sutra do 19h</option><option value="29">Danas za sutra do 12h</option></select></label>}
              <label>Predaja<select className="field" value={preferences.pickup} onChange={e => updatePreference("pickup", e.target.value as PostExpressPreferences["pickup"])}><option value="1">Na šalteru</option><option value="2">Kurir na adresi</option></select></label>
              <label>Poštarinu plaća<select className="field" value={preferences.payer} onChange={e => updatePreference("payer", e.target.value as PostExpressPreferences["payer"])}><option value="1">Pošiljalac po fakturi</option><option value="2">Pošiljalac u gotovini</option></select></label>
              {preferences.pickup === "2" && !direct && <>
                <label>Preuzimanje od<input className="field" type="time" step={1800} value={preferences.from} onChange={e => updatePreference("from", e.target.value)} /></label>
                <label>Preuzimanje do<input className="field" type="time" step={1800} value={preferences.to} onChange={e => updatePreference("to", e.target.value)} /></label>
              </>}
              <label>Opis sadržine<input className="field" value={preferences.content} maxLength={100} onChange={e => updatePreference("content", e.target.value)} /></label>
              <label>Tekući račun za otkupninu<input className="field" value={preferences.bank} placeholder="000-0000000000000-00" maxLength={20} onChange={e => updatePreference("bank", e.target.value)} /></label>
              <label>Šifra plaćanja<select className="field" value={preferences.paymentCode} onChange={e => updatePreference("paymentCode", e.target.value as PostExpressPreferences["paymentCode"])}>{["120","121","189","190"].map(code => <option key={code}>{code}</option>)}</select></label>
              {!direct && <label>Model bez posebne reference<select className="field" value={preferences.model} onChange={e => updatePreference("model", e.target.value as PostExpressPreferences["model"])}><option value="">Bez modela</option><option>00</option></select></label>}
            </div>
            {direct && preferences.pickup === "2" && <p>Dolazak kurira dogovorite sa Poštom na 0800 100 808. Registracija pošiljke ne zakazuje termin.</p>}
            <label className="post-express-check"><input type="checkbox" checked={save} onChange={e => { setSave(e.target.checked); setConfirmed(false); }} /> Zapamti podešavanja za naredne porudžbine</label>
          </details>
          {!!invalidField && <p role="status" className="order-fulfillment-warning">{invalidField}</p>}
          {missingBank && <p className="order-fulfillment-warning">Unesite i proverite ugovoreni račun za isplatu otkupnine.</p>}
          <label className="post-express-check"><input type="checkbox" disabled={disabled || refreshing || !body.success || invalidDate || missingBank} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> Potvrđujem podatke, račun za otkupninu i {direct ? "registraciju pošiljke" : "pripremu zahteva"} kod Pošte.</label>
          <button type="button" className="button button-dark" disabled={disabled || refreshing || !confirmed || missingBank || !body.success || invalidDate} onClick={e => void queue(e.currentTarget)}>
            {submitting ? "Čuvam…" : direct ? "Registruj pošiljku" : "Sačuvaj nacrt u Web Express-u"}
          </button>
          {direct ? <p>Pošta odmah dodeljuje broj pošiljke, a adresnica se štampa odavde.</p>
            : <p>Slanje zahteva i štampu adresnice završite u <a href={webExpressPortal} target="_blank" rel="noopener noreferrer">portalu Pošte</a>.</p>}
        </>}
        {state && <details className="post-express-settings post-express-connection">
          <summary>Pristup i praćenje pošiljke</summary>
          {direct && <p>Direktna veza sa Poštom je uključena. Kretanje pošiljke proverava se na 30 minuta.</p>}
          <p>{state.portalVerifiedAt ? "Pristup Web Express portalu potvrđen." : "Čeka se potvrda pristupa portalu."}</p>
          {!direct && state.wspStatus === "not_registered" && <p>Za automatsko praćenje pošiljke Pošta treba da aktivira WSP pristup.</p>}
        </details>}
        {!state && !loading && <a href={webExpressNew} target="_blank" rel="noopener noreferrer">Otvori portal Pošte <ExternalLink size={14} /></a>}
      </div>}
    </section>
  );
}
