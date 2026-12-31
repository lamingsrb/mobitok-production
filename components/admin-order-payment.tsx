"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Check, ChevronDown, CreditCard, Landmark, LoaderCircle } from "lucide-react";
import { orderDateTime, rsd } from "./order-print";
import "./admin-order-payment.css";

type Transfer = { reference: string; expires_at: string; amount_minor: number; status: string };
export type CardAttempt = { gateway_order_id: string; status: string; purchase_time: string };
type PaymentOrder = {
  id: string;
  reference: string;
  status: string;
  demo: boolean;
  currency: string;
  payment_method?: string;
  payment_status?: string;
  payment_confirmation_source?: string | null;
  can_cancel?: boolean;
  fulfillment?: { cardDispatchUntil?: string | null; shipped_at?: string | null; shipment_returned_at?: string | null } | null;
  payable_total?: number | null;
  bank_transfer?: Transfer | null;
  card_attempts?: CardAttempt[];
};

type Props = {
  order: PaymentOrder;
  api: <T,>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;
  onSaved: (status: "paid" | "review_required") => Promise<void> | void;
  locked?: boolean;
  onBusyChange?: (busy: boolean) => void;
};

type ReceiptResult = {
  orderId: string;
  paymentStatus: "paid" | "review_required";
  confirmationSource: string;
  amountMinor: number;
  currency: string;
  bankVerifiedAutomatically: boolean;
};

function PaymentHelp({ text }: { text: string }) {
  return (
    <div className="admin-order-payment aop-help">
      <p>{text}</p>
      <a href="/admin?sekcija=placanje-dostava">Plaćanje i dostava <ArrowUpRight size={16} aria-hidden="true" /></a>
    </div>
  );
}

export function cardStatus(status?: string | null) {
  switch (status) {
    case "authorized": return "rezervisano";
    case "paid": return "naplaćeno";
    case "pending": return "čeka potvrdu banke";
    case "failed": return "neuspešan pokušaj";
    case "expired": return "istekao rok na sajtu";
    case "cancelled": return "otkazano plaćanje";
    case "refund_pending": return "čeka potvrdu povraćaja";
    case "refunded": return "potvrđen povraćaj";
    default: return "potrebna provera";
  }
}

function released(order: PaymentOrder) {
  return order.payment_status === "cancelled" && order.payment_confirmation_source === "admin_portal";
}

function cardInstruction(order: PaymentOrder) {
  const cancelHint = order.can_cancel && order.status !== "cancelled"
    ? " Ako kupac odustaje, posebno izaberi „Otkaži porudžbinu“." : "";
  if (order.payment_status === "refunded")
    return "Povraćaj na karticu je potvrđen. Kupac može proveriti knjiženje kod svoje banke." + cancelHint;
  if (released(order))
    return "Rezervacija je oslobođena bez naplate. Nema iznosa za povraćaj. Kupac može proveriti raspoloživa sredstva kod svoje banke." + cancelHint;
  if (order.payment_status === "refund_pending")
    return "Povraćaj je u obradi. Proveri ishod u Transakcijama i nemoj ponavljati zahtev.";
  if (order.payment_status === "paid")
    return "Naplata je evidentirana. Za povraćaj celog iznosa na istu karticu otvori transakciju i proveri da li je dostupno „Vrati novac“.";
  if (order.status === "cancelled" && order.payment_status === "review_required" &&
      order.payment_confirmation_source === "bank_notification")
    return "Banka je odobrila rezervaciju za otkazanu porudžbinu. Proveri stanje u Transakcijama. Ako je iznos još rezervisan, izaberi „Oslobodi rezervaciju“. Ne šalji robu.";
  if (order.status === "cancelled")
    return "Otkazana je porudžbina. To ne potvrđuje oslobađanje rezervacije ili povraćaj novca. Proveri stanje u Transakcijama pre dalje obrade.";
  if (order.payment_status === "authorized") {
    if (order.fulfillment?.shipment_returned_at)
      return "Paket je vraćen. Pre dalje obrade proveri rezervaciju u Transakcijama.";
    if (order.fulfillment?.shipped_at)
      return "Pošiljka je predata kuriru. Otvori transakciju i proveri stanje. Ako je iznos i dalje rezervisan, izaberi „Potvrdi naplatu“.";
    if (!(Date.parse(order.fulfillment?.cardDispatchUntil ?? "") > Date.now()))
      return "Važenje rezervacije nije potvrđeno. Zadrži paket i proveri stanje u Transakcijama.";
    return "Novac je rezervisan na kartici. Naplatu potvrdi u Transakcijama posle predaje kuriru. Ako kupac odustane pre slanja, proveri da li možeš da oslobodiš rezervaciju.";
  }
  return "Proveri stanje u Transakcijama. Dok se ishod ne razjasni, ne šalji robu i ne traži novo plaćanje.";
}

function CardPayment({ order, api }: Pick<Props, "order" | "api">) {
  const attempts = [...(order.card_attempts ?? [])].sort((a, b) => Date.parse(b.purchase_time) - Date.parse(a.purchase_time));
  const [checking, setChecking] = useState(false);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const showPortal = Boolean(error) || (!released(order) && (
    order.payment_status === "review_required" || attempts.length > 1 ||
    (order.status === "cancelled" && !["paid", "refunded"].includes(order.payment_status ?? ""))
  ));
  async function checkReservation() {
    if (checking) return;
    setChecking(true);
    setAnswer("");
    setError("");
    try {
      const proof = await api<{ orderId: string; authorizedAt: string; amountMinor: number; currency: string }>(
        "/api/admin/payments/inquiry", { method: "POST", body: JSON.stringify({ orderId: order.id }) });
      if (proof.orderId !== order.id || proof.currency !== "RSD" || !Number.isFinite(Date.parse(proof.authorizedAt)) ||
        !order.payable_total || proof.amountMinor !== Math.round(order.payable_total * 100))
        throw new Error("Podaci se ne poklapaju. Proveri istoriju na portalu banke.");
      setAnswer(`Banka je odobrila rezervaciju od ${rsd(proof.amountMinor / 100)} (${orderDateTime(proof.authorizedAt)}). Konačna naplata nije potvrđena.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proveri status na portalu banke.");
    } finally { setChecking(false); }
  }
  return (
    <section className="admin-order-payment aop-help" aria-label="Provera kartičnog plaćanja" tabIndex={-1}>
      <div className="aop-heading">
        <CreditCard size={20} aria-hidden="true" />
        <div>
          <strong>Kartica · {released(order) ? "rezervacija oslobođena" : cardStatus(order.payment_status)}</strong>
          <p>{cardInstruction(order)}</p>
        </div>
      </div>
      <dl className="aop-facts">
        {order.currency === "RSD" && typeof order.payable_total === "number" &&
          <div><dt>Iznos sa dostavom</dt><dd>{rsd(order.payable_total)}</dd></div>}
        {attempts.map(attempt =>
          <div key={attempt.gateway_order_id}>
            <dt>ID naloga u banci · {orderDateTime(attempt.purchase_time)}</dt>
            <dd>{attempt.gateway_order_id}{attempts.length > 1 && " · " + cardStatus(attempt.status)}</dd>
          </div>)}
      </dl>
      <div className="aop-links">
        <a href={`/admin?sekcija=transakcije&porudzbina=${encodeURIComponent(order.reference)}`}>
          Upravljaj transakcijom <ArrowUpRight size={16} aria-hidden="true" />
        </a>
        {attempts.length === 1 && !["paid", "refunded", "refund_pending", "cancelled"].includes(order.payment_status ?? "") &&
          <button className="aop-button" type="button" disabled={checking} onClick={checkReservation}>
            {checking ? "Proveravam…" : "Proveri rezervaciju u banci"}
          </button>}
        {showPortal &&
          <a href="https://ecommerce.raiffeisenbank.rs/rbrs/merchant/" target="_blank" rel="noopener noreferrer">
            Otvori portal banke <ArrowUpRight size={16} aria-hidden="true" />
          </a>}
      </div>
      {answer && <p role="status"><strong>{answer}</strong></p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export default function AdminOrderPayment(props: Props) {
  const { order } = props;
  if (order.demo) return null;
  if (order.payment_method === "card") return <CardPayment key={order.id + order.payment_status} order={order} api={props.api} />;
  if (order.payment_method !== "ips_qr") return null;
  if (order.payment_status === "review_required") {
    return <PaymentHelp text="Priliv je evidentiran, ali porudžbina zahteva proveru. Ne šalji robu dok ne razrešiš uplatu." />;
  }
  if (order.payment_status !== "pending" && order.payment_status !== "expired") return null;

  const transfer = order.bank_transfer;
  const amountMinor = Math.round(Number(order.payable_total) * 100);
  if (order.currency !== "RSD" || !Number.isSafeInteger(amountMinor) || amountMinor < 1 ||
      !transfer?.reference || !Number.isFinite(Date.parse(transfer.expires_at)) ||
      Number(transfer.amount_minor) !== amountMinor || transfer.status !== order.payment_status) {
    return <PaymentHelp text="Podaci za proveru QR uplate nisu potpuni ili se ne poklapaju. Osveži porudžbinu i proveri nalog pre potvrde." />;
  }
  // Discard a draft if a refresh changes the order, payment or expected amount.
  const key = [order.id, order.status, transfer.status, transfer.reference, transfer.expires_at, amountMinor].join("/");
  return <ReceiptForm key={key} {...props} transfer={transfer} amountMinor={amountMinor} />;
}

function ReceiptForm({
  order, api, onSaved, locked, onBusyChange, transfer, amountMinor,
}: Props & { transfer: Transfer; amountMinor: number }) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState("");
  const [occurredAt, setOccurredAt] = useState("");
  const [evidence, setEvidence] = useState<"activity" | "statement">("activity");
  const [note, setNote] = useState("");
  const activity = evidence === "activity";
  const sourceNote = activity ? "Provereno u prometu poslovnog računa." : "Provereno na bankarskom izvodu.";
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<ReceiptResult["paymentStatus"]>();
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const inFlight = useRef(false);
  const disabled = locked || saving;
  const amount = rsd(amountMinor / 100);
  const deadline = new Date(transfer.expires_at);
  const late = transfer.status === "expired" || !["received", "reviewing"].includes(order.status)
    || deadline.getTime() <= Date.now();

  function edit() {
    setError("");
    setConfirmed(false);
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || saved || inFlight.current || !confirmed) return;
    const date = new Date(occurredAt);
    if (!late && deadline.getTime() <= Date.now()) {
      setConfirmed(false);
      setError("Rok uplate je upravo istekao. Proveri podatke pre evidentiranja zakasnele uplate.");
      return;
    }
    if (!reference.trim() || !Number.isFinite(date.getTime()) || date.getTime() > Date.now()) {
      setError("Unesi ID transakcije iz banke i stvarno vreme priliva koje nije u budućnosti.");
      return;
    }
    const body = {
      orderId: order.id, operation: "received", reference: reference.trim(), amountMinor,
      // The legacy admin_bank_statement source covers manually verified account entries.
      // Record the exact evidence used alongside the bank's transaction identifier.
      occurredAtISO: date.toISOString(), note: [sourceNote, note.trim()].filter(Boolean).join(" "),
      dispatched: false, bankConfirmed: true,
    };
    const signature = JSON.stringify(body);
    // A retry after a lost response must submit the very same receipt.
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    inFlight.current = true;
    setSaving(true);
    setError("");
    onBusyChange?.(true);
    try {
      const { result } = await api<{ result: ReceiptResult }>("/api/admin/payments/reconcile", {
        method: "POST", body: JSON.stringify({ ...body, idempotencyKey: attempt.current.key }),
      }, 25000);
      if (result?.orderId !== order.id || result.amountMinor !== amountMinor || result.currency !== "RSD" ||
          result.confirmationSource !== "admin_bank_statement" || result.bankVerifiedAutomatically !== false ||
          !["paid", "review_required"].includes(result.paymentStatus)) {
        throw new Error("Nije potvrđen ishod upisa. Osveži porudžbinu i proveri status uplate.");
      }
      setSaved(result.paymentStatus);
      try {
        await onSaved(result.paymentStatus);
      } catch {
        setError("Priliv je evidentiran. Osveži pregled da učitaš novo stanje.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Nije potvrđen upis. Proveri stanje pre ponovnog pokušaja.");
    } finally {
      inFlight.current = false;
      setSaving(false);
      onBusyChange?.(false);
    }
  }

  if (saved) {
    return <div className="admin-order-payment aop-help">
      <p role="status">{saved === "paid" ? "Uplata je evidentirana." : "Kasna uplata je evidentirana za proveru. Ne šalji robu."}</p>
      {error && <p role="alert">{error}</p>}
    </div>;
  }

  return (
    <section className="admin-order-payment" aria-label="Provera QR uplate">
      <div className="aop-summary">
        <div className="aop-heading">
          <Landmark size={20} aria-hidden="true" />
          <div>
            <strong>{late ? "Proveri naknadnu QR uplatu" : "Ručna potvrda QR uplate"}</strong>
            <p>{late
              ? "Naknadni priliv ide na proveru. Porudžbina se ne otvara ponovo."
              : "Ako je novac već na računu firme, ne moraš da čekaš izvod. Prenos u Calculus čeka potvrdu priliva."}</p>
          </div>
        </div>
        <dl className="aop-facts">
          <div><dt>Ukupno sa dostavom</dt><dd>{amount}</dd></div>
          <div><dt>Poziv na broj</dt><dd>00 / {transfer.reference}</dd></div>
          <div><dt>Rok uplate</dt><dd><time dateTime={transfer.expires_at}>{deadline.toLocaleString("sr-Latn-RS", {
            year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
          })}</time></dd></div>
        </dl>
        <button type="button" className="aop-button" aria-expanded={open} aria-controls={formId} disabled={disabled}
          onClick={() => { edit(); setOpen(!open); }}>
          {open ? "Zatvori obrazac" : "Evidentiraj uplatu"} <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <form id={formId} hidden={!open} onSubmit={recordPayment} autoComplete="off">
        <fieldset className="aop-source" disabled={disabled}>
          <legend>Gde je potvrđen priliv?</legend>
          {(["activity", "statement"] as const).map(source => (
            <label key={source}>
              <input type="radio" name={formId + "-source"} checked={evidence === source}
                onChange={() => { edit(); setEvidence(source); setReference(""); setOccurredAt(""); setNote(""); }} />
              {source === "activity" ? "Promet u aplikaciji banke" : "Bankarski izvod"}
            </label>
          ))}
        </fieldset>
        <p className="aop-instruction">{activity
          ? "U prometu računa MOBITOK-a otvori primljenu uplatu. Uporedi iznos i poziv na broj, pa prepiši ID i vreme transakcije. Poruka kupca ili skeniran QR nisu potvrda priliva."
          : "Uporedi priliv sa iznosom i pozivom na broj iz naloga. Prepiši referencu i vreme sa izvoda."}</p>
        <div className="aop-fields">
          <label>{activity ? "ID transakcije u banci" : "Referenca sa izvoda"}
            <input type="text" value={reference} placeholder="ID transakcije u banci" maxLength={128}
              required disabled={disabled} onChange={e => { edit(); setReference(e.target.value); }} />
          </label>
          <label>Datum i vreme uplate
            <input type="datetime-local" value={occurredAt} required disabled={disabled}
              onChange={e => { edit(); setOccurredAt(e.target.value); }} />
          </label>
          <label>Beleška uz uplatu (opciono)
            <input type="text" value={note} maxLength={900} disabled={disabled}
              onChange={e => { edit(); setNote(e.target.value); }} />
          </label>
        </div>
        <div className="aop-actions">
          <label className="aop-confirm">
            <input type="checkbox" checked={confirmed} required disabled={disabled}
              onChange={e => setConfirmed(e.target.checked)} />
            <span>{activity ? "U prometu je potvrđen" : "Na izvodu je potvrđen"} priliv od <b>{amount}</b> za porudžbinu <b>{order.reference}</b>. Iznos i poziv na broj se poklapaju.</span>
          </label>
          <button type="submit" className="aop-button" disabled={disabled || !confirmed || !reference.trim() || !occurredAt}>
            {saving ? <LoaderCircle className="account-spin" size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
            {saving ? "Čuvanje…" : late ? "Evidentiraj za proveru" : "Potvrdi uplatu"}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
