"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Clipboard, CircleAlert, LoaderCircle, PackageCheck, Truck } from "lucide-react";
import { localOtpDraft, otpObservation, type OtpObservation, type PackingSource } from "@/lib/fulfillment-drafts";
import {
  dispatchRows, orderDateTime, paymentInstruction, paymentMethodName, PrintButton, rsd,
  type DispatchPrintData, type ShippingCustomer,
} from "./order-print";
import "./order-fulfillment.css";
import PostExpressPreparation, { type PostStatusChange } from "./post-express";
import {
  postExpressMovementLabels, postExpressTracking, webExpressPortal, type PostExpressLabel, type PostExpressMovement,
} from "@/lib/post-express";
type PostExpressApi = <T>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;

export type FulfillmentStage = "awaiting_goods" | "ready_to_pack" | "packed" | "fiscalized" | "label_created" |
  "shipped" | "delivered" | "returned" | "cancelled";
export type FulfillmentStageAction = "packed" | "shipped" | "delivered";
export type CalculusAutomation = {
  receiptsEnabled: boolean;
  packingEnabled: boolean;
  fiscalTrackingEnabled: boolean;
  deliveryDetailsEnabled: boolean;
  shipmentEmailEnabled: boolean;
};
export type OrderFulfillmentState = OtpObservation & {
  stage: FulfillmentStage;
  version: number;
  packed_at?: string | null;
  fiscal_number?: string | null;
  fiscal_document_id?: string | null;
  fiscalized_at?: string | null;
  fiscal_checked_at?: string | null;
  fiscal_error?: string | null;
  otp_state: "not_sent" | "queued" | "sending" | "draft" | "posted" | "review_required" | "manual";
  otp_document_id?: string | null;
  otp_document_number?: string | null;
  otp_error?: string | null;
  shipment_provider?: string | null;
  shipment_number?: string | null;
  shipment_weight_grams?: number | null;
  cardDispatchUntil?: string | null;
  canRecordShipment?: boolean;
  canReturnShipment?: boolean;
  shipment_returned_at?: string | null;
  shipment_return_note?: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
  canPack: boolean;
  canShip: boolean;
  canDeliver: boolean;
  canManual: boolean;
  canRetry: boolean;
};

type FulfillmentOrder = Omit<PackingSource, "fulfillment"> & {
  id: string;
  customer?: ShippingCustomer;
  fulfillment?: OrderFulfillmentState | null;
  post_express?: { status: string; code?: string | null; label_number?: string | null } | null;
  post_movement?: PostExpressMovement | null;
  supplier_orders?: { status: string }[] | null;
};

const stageLabel: Record<FulfillmentStage, string> = {
  awaiting_goods: "Za pakovanje",
  ready_to_pack: "Za pakovanje",
  packed: "Spakovano",
  fiscalized: "Fiskalizovano",
  label_created: "Adresnica napravljena",
  shipped: "Predato kuriru",
  delivered: "Isporučeno",
  returned: "Vraćeno",
  cancelled: "Otkazano",
};

const otpLabel: Record<OrderFulfillmentState["otp_state"], string> = {
  not_sent: "Čeka otpremnicu",
  queued: "U redu za obradu",
  sending: "Obrada u toku",
  draft: "Nacrt u Calculusu",
  posted: "Proknjižena",
  review_required: "Potrebna provera",
  manual: "Evidentirana ručna obrada",
};

const shippingFilters = [
  { value: "all", label: "Sve" },
  { value: "goods", label: "Proveri pre pakovanja" },
  { value: "packing", label: "Za pakovanje" },
  { value: "fiscal", label: "Za fiskalizaciju" },
  { value: "dispatch", label: "Za adresnicu i predaju" },
  { value: "sent", label: "Poslato" },
  { value: "returned", label: "Vraćeno od kurira" },
] as const;

export type ShippingFilter = typeof shippingFilters[number]["value"];

function fiscalEvidence(order: FulfillmentOrder) {
  const fulfillment = order.fulfillment;
  return Boolean(fulfillment?.fiscal_number && fulfillment.fiscal_document_id &&
    fulfillment.fiscal_document_id === order.calculus_export?.document_id);
}

function beforePacking(stage?: FulfillmentStage) {
  return stage === "awaiting_goods" || stage === "ready_to_pack";
}

function supplierIssue(order: FulfillmentOrder) {
  return Boolean(order.supplier_orders?.some(group => group.status === "issue"));
}

export function postExpressPending(order: FulfillmentOrder) {
  return ["queued", "preparing", "submitting"].includes(order.post_express?.status ?? "");
}

export function canPackOrder(order: FulfillmentOrder) {
  return !order.demo && ["received", "reviewing"].includes(order.status) &&
    beforePacking(order.fulfillment?.stage) && order.fulfillment?.canPack === true && !order.fulfillment.packed_at &&
    !supplierIssue(order) && paymentInstruction(order).tone !== "hold";
}

export function filterShippingOrders<T extends FulfillmentOrder>(orders: readonly T[], filter: ShippingFilter): T[] {
  if (filter === "all") return orders.slice();
  return orders.filter((order) => {
    const stage = order.fulfillment?.stage;
    if (!stage || order.demo || order.status === "cancelled") return false;
    if (filter === "sent") return stage === "shipped" || stage === "delivered";
    if (filter === "returned") return stage === "returned";
    if (order.status === "completed") return false;
    if (filter === "goods") return beforePacking(stage) && !canPackOrder(order);
    if (filter === "packing") return canPackOrder(order);
    if (filter === "fiscal") return stage === "packed" && !fiscalEvidence(order);
    return stage === "fiscalized" || stage === "label_created" ||
      (stage === "packed" && fiscalEvidence(order));
  });
}

export function ShippingOrderFilter({ orders, filter, onFilter }: {
  orders: readonly FulfillmentOrder[];
  filter: ShippingFilter;
  onFilter: (value: ShippingFilter) => void;
}) {
  const inputId = useId();
  const filteredCount = filterShippingOrders(orders, filter).length;
  return (
    <div className="order-shipping-filter">
      <label htmlFor={inputId}>Slanje</label>
      <select id={inputId} className="field" value={filter} onChange={(event) => onFilter(event.target.value as ShippingFilter)}>
        {shippingFilters.map(({ value, label }) => (
          <option key={value} value={value}>{label} ({filterShippingOrders(orders, value).length})</option>
        ))}
      </select>
      <small aria-live="polite">{filteredCount} porudžbina u izabranoj fazi.</small>
    </div>
  );
}

function Milestones({ order, fulfillment }: { order: FulfillmentOrder; fulfillment: OrderFulfillmentState }) {
  const stage = fulfillment.stage;
  const packed = Boolean(fulfillment.packed_at);
  const terminal = stage === "cancelled" || stage === "returned";
  const fiscalized = fiscalEvidence(order);
  const labelCreated = Boolean(fulfillment.shipment_number) || stage === "label_created";
  const shipped = Boolean(fulfillment.shipped_at) || stage === "shipped" || stage === "delivered";
  const delivered = Boolean(fulfillment.delivered_at) || stage === "delivered";
  const steps = [
    { label: "Spakovano", done: packed, current: beforePacking(stage) },
    { label: "Fiskalizovano", done: fiscalized, current: stage === "packed" && !fiscalized },
    { label: "Adresnica", done: labelCreated, current: packed && fiscalized && !labelCreated && !shipped },
    { label: "Poslato", done: shipped, current: labelCreated && !shipped },
    { label: "Isporučeno", done: delivered, current: shipped && !delivered },
  ];
  return (
    <ol className="order-fulfillment-steps" aria-label="Koraci isporuke">
      {steps.map(({ label, done, current }) => (
        <li key={label} data-state={done ? "done" : current && !terminal ? "current" : "pending"}
          aria-current={current && !terminal ? "step" : undefined}>
          {done ? <CheckCircle2 size={14} aria-hidden="true" /> : <span className="order-fulfillment-step-dot" aria-hidden="true" />}
          <span>{label}</span><span className="sr-only">{done ? " — završeno" : current && !terminal ? " — trenutna faza" : " — čeka potvrdu"}</span>
        </li>
      ))}
    </ol>
  );
}

export type ShipmentSubmission = {
  provider: string;
  shipmentNumber: string;
  weightGrams: number | null;
};

function providerCode(value: string) {
  const trimmed = value.trim();
  return /^post[ _-]express$/i.test(trimmed) ? "post_express" : trimmed;
}

function providerName(value?: string | null) {
  return value && providerCode(value) === "post_express" ? "Post Express" : value || "Post Express";
}

function prepareDispatch(order: FulfillmentOrder, provider: string, weightGrams: number | null, shipmentNumber: string | null): DispatchPrintData | null {
  const { fullName, address, postalCode, city, phone } = order.customer ?? {};
  const payment = paymentInstruction(order);
  if (!fullName?.trim() || !address?.trim() || !postalCode?.trim() || !city?.trim() || !phone?.trim() ||
    order.currency !== "RSD" || typeof order.payable_total !== "number" || !Number.isFinite(order.payable_total) ||
    order.payable_total < 0 || !provider || payment.collect === null) return null;
  return {
    reference: order.reference, recipient: fullName.trim(), address: address.trim(), postalCode: postalCode.trim(),
    city: city.trim(), phone: phone.trim(), paymentMethod: paymentMethodName(order.payment_method),
    collect: payment.collect, provider: providerName(provider), weightGrams, shipmentNumber,
  };
}

function CopyText({ value, label, disabled = false }: { value: string; label: string; disabled?: boolean }) {
  const [feedback, setFeedback] = useState<"copied" | "fallback" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("copied");
    } catch {
      setFeedback("fallback");
    }
  }
  return (
    <div className="order-fulfillment-copy">
      <button type="button" className="button button-light" disabled={disabled} onClick={() => void copy()}>
        <Clipboard size={15} aria-hidden="true" /> {label}
      </button>
      {feedback === "copied" && <small role="status">Kopirano.</small>}
      {feedback === "fallback" && (
        <label className="order-fulfillment-copy-fallback">
          Označite i kopirajte tekst
          <textarea className="field" readOnly value={value} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
    </div>
  );
}

function ShipmentPreparation({ order, fulfillment, allowPreparation, locked, onShipment, onPrintDispatch, onPrintLabel,
  postExpressApi, onPostStatus, postSubmitting, setPostSubmitting }: {
  order: FulfillmentOrder;
  fulfillment: OrderFulfillmentState;
  allowPreparation: boolean;
  locked: boolean;
  onShipment: (shipment: ShipmentSubmission) => Promise<boolean>;
  onPrintDispatch: (data: DispatchPrintData) => void;
  onPrintLabel: (label: PostExpressLabel | string) => void;
  postExpressApi?: PostExpressApi;
  onPostStatus?: PostStatusChange;
  postSubmitting: boolean;
  setPostSubmitting: (value: boolean) => void;
}) {
  const titleId = useId();
  const manualForm = useRef<HTMLDetailsElement>(null);
  const trackingInput = useRef<HTMLInputElement>(null);
  const canRecord = fulfillment.canRecordShipment === true;
  const [editing, setEditing] = useState(!fulfillment.shipment_number);
  const [provider, setProvider] = useState(providerName(fulfillment.shipment_provider));
  const [weight, setWeight] = useState(fulfillment.shipment_weight_grams?.toString() ?? "");
  const [tracking, setTracking] = useState(fulfillment.shipment_number ?? "");
  const normalizedProvider = providerCode(provider);
  const enteredWeight = weight.trim() ? Number(weight) : null;
  const validWeight = enteredWeight === null ||
    (/^\d{1,7}$/.test(weight.trim()) && Number.isInteger(enteredWeight) && enteredWeight >= 1 && enteredWeight <= 1_000_000);
  const validProvider = normalizedProvider.length > 0 && normalizedProvider.length <= 60 &&
    !/[\u0000-\u001F\u007F-\u009F]/.test(normalizedProvider);
  const enteredTracking = tracking.trim();
  const validTracking = /^[A-Za-z0-9][A-Za-z0-9./_-]{2,59}$/.test(enteredTracking);
  const savedTracking = fulfillment.shipment_number &&
    normalizedProvider.toLowerCase() === providerCode(fulfillment.shipment_provider ?? "").toLowerCase() &&
    enteredTracking.toUpperCase() === fulfillment.shipment_number.toUpperCase() ? fulfillment.shipment_number : null;
  const preview = allowPreparation && validProvider
    ? prepareDispatch(order, normalizedProvider, validWeight ? enteredWeight : null, savedTracking) : null;
  const dispatch = validWeight ? preview : null;
  const offerPost = canRecord && fulfillment.stage === "fiscalized" && !fulfillment.shipment_number;
  const preparing = offerPost && postExpressPending(order);
  const editingForm = canRecord && editing;
  const clipboardText = dispatch
    ? ["Nalog za slanje — MOBITOK", ...dispatchRows(dispatch).map(([label, value]) => label + ": " + value)].join("\n")
    : "";

  if (!allowPreparation && !canRecord) return null;
  return (
    <section className="order-shipment-preparation" aria-labelledby={titleId}>
      <h5 id={titleId}>{allowPreparation ? "Nalog za slanje" : "Naknadna evidencija pošiljke"}</h5>
      {allowPreparation && (
        <>
          {preview ? (
            <dl className="order-shipment-preview">
              <div><dt>Primalac</dt><dd>{preview.recipient}<br />{preview.phone}</dd></div>
              <div><dt>Adresa</dt><dd>{preview.address}<br />{preview.postalCode} {preview.city}</dd></div>
              <div><dt>Otkupnina</dt><dd>{rsd(preview.collect)}</dd></div>
            </dl>
          ) : <p className="order-fulfillment-warning" role="status">Za pripremu naloga proverite adresu, telefon, plaćanje, iznos porudžbine i unete podatke pošiljke.</p>}
        </>
      )}
      {offerPost && postExpressApi && preview && normalizedProvider === "post_express" &&
        <PostExpressPreparation onPrintLabel={onPrintLabel} onStatus={onPostStatus} api={postExpressApi} orderId={order.id} version={fulfillment.version}
          submitting={postSubmitting} setSubmitting={setPostSubmitting}
          dispatch={preview} disabled={locked} knownStatus={order.post_express?.status} weight={weight} setWeight={setWeight}
          onManualEntry={() => {
            if (manualForm.current) manualForm.current.open = true;
            trackingInput.current?.focus({ preventScroll: true });
            trackingInput.current?.scrollIntoView({ block: "nearest" });
          }} />}
      {normalizedProvider === "post_express" && fulfillment.shipment_number &&
        <div className="order-shipment-actions">
          <a className="button button-light" href={postExpressTracking} target="_blank" rel="noopener noreferrer">Prati pošiljku</a>
          {order.post_express?.label_number === fulfillment.shipment_number
            ? <PrintButton label="Štampaj adresnicu" disabled={locked} onClick={() => onPrintLabel(order.id)} />
            : <a className="button button-light" href={webExpressPortal} target="_blank" rel="noopener noreferrer">Zahtevi i adresnice</a>}
          {order.post_movement && <span className="order-fulfillment-note" data-testid="post-movement">
            {postExpressMovementLabels[order.post_movement.status]}
            {order.post_movement.at && ` · ${order.post_movement.place} · ${order.post_movement.at}`}
          </span>}
        </div>}
      {editingForm && !preparing ? (
        <details ref={manualForm} className="order-shipment-manual"
          open={!offerPost || !postExpressApi}>
          <summary>Broj sa adresnice i izbor kurira</summary>
          <form className="order-shipment-form" onSubmit={async (event) => {
            event.preventDefault();
            if (locked || !validProvider || !validWeight || !validTracking) return;
            if (await onShipment({ provider: normalizedProvider, shipmentNumber: enteredTracking.toUpperCase(), weightGrams: enteredWeight })) setEditing(false);
          }}>
            <div className="order-shipment-fields">
              <label>Kurirska služba
                <input className="field" type="text" maxLength={60} required value={provider} onChange={(event) => setProvider(event.target.value)}
                  aria-invalid={!validProvider} disabled={locked} />
              </label>
              <label>Masa paketa (g, opciono)
                <input className="field" inputMode="numeric" maxLength={7} pattern="[0-9]{1,7}" value={weight}
                  onChange={(event) => setWeight(event.target.value)} aria-invalid={!validWeight} disabled={locked} placeholder="npr. 250" />
              </label>
            </div>
            {!validWeight && <small className="order-fulfillment-warning">Upišite ceo broj grama od 1 do 1.000.000 ili ostavite polje prazno.</small>}
            <label>Broj pošiljke sa adresnice
              <input ref={trackingInput} className="field" type="text" required maxLength={60} value={tracking}
                onChange={(event) => setTracking(event.target.value)} aria-invalid={Boolean(enteredTracking) && !validTracking}
                disabled={locked} autoCapitalize="characters" spellCheck={false} placeholder="Broj koji je dodelio kurir" />
            </label>
            {enteredTracking && !validTracking && <small className="order-fulfillment-warning">Broj pošiljke mora početi slovom ili cifrom i imati 3–60 dozvoljenih znakova (slova, cifre, . / _ -).</small>}
            <div className="order-shipment-actions">
              <button type="submit" className="button button-dark" disabled={locked || !validProvider || !validWeight || !validTracking}>Sačuvaj broj pošiljke</button>
              {allowPreparation && dispatch && (
                <>
                  <CopyText key={clipboardText} value={clipboardText} label="Kopiraj podatke za kurira" disabled={locked} />
                  <PrintButton label="Štampaj podatke za kurira" disabled={locked} onClick={() => onPrintDispatch(dispatch)} />
                </>
              )}
              {fulfillment.shipment_number && <button type="button" className="button button-light" disabled={locked} onClick={() => {
                setProvider(providerName(fulfillment.shipment_provider)); setWeight(fulfillment.shipment_weight_grams?.toString() ?? "");
                setTracking(fulfillment.shipment_number ?? ""); setEditing(false);
              }}>Odustani</button>}
            </div>
          </form>
        </details>
      ) : !preparing && (
        <div className="order-shipment-actions">
          {allowPreparation && dispatch && (
            <>
              <CopyText key={clipboardText} value={clipboardText} label="Kopiraj podatke za kurira" disabled={locked} />
              <PrintButton label="Štampaj podatke za kurira" disabled={locked} onClick={() => onPrintDispatch(dispatch)} />
            </>
          )}
          {canRecord && <button type="button" className="button button-light" disabled={locked} onClick={() => setEditing(true)}>
            Izmeni podatke pošiljke
          </button>}
        </div>
      )}
    </section>
  );
}

export default function OrderFulfillment({ order, automation, fiscalMail, busy, locked, error, onStage, onManual, onRetry, onShipment, onShipmentReturn, onPrintDispatch, onPrintLabel, postExpressApi, onPostStatus, onPostBusy }: {
  order: FulfillmentOrder;
  onPostBusy?: (id: string, busy: boolean) => void;
  automation?: CalculusAutomation;
  fiscalMail?: ReactNode;
  busy: boolean;
  locked: boolean;
  error?: string;
  onStage: (stage: FulfillmentStageAction) => void;
  onManual: (note: string) => Promise<boolean>;
  onRetry: () => void;
  onShipment: (shipment: ShipmentSubmission) => Promise<boolean>;
  onShipmentReturn: (note: string) => Promise<boolean>;
  onPrintDispatch: (data: DispatchPrintData) => void;
  onPrintLabel: (label: PostExpressLabel | string) => void;
  postExpressApi?: PostExpressApi;
  onPostStatus?: PostStatusChange;
}) {
  const titleId = useId();
  const [manual, setManual] = useState(false);
  const [note, setNote] = useState("");
  const [copyFeedback, setCopyFeedback] = useState("");
  const [returnForm, setReturnForm] = useState(false);
  const [returnNote, setReturnNote] = useState("");
  const [postSubmitting, setPostSubmitting] = useState(false);
  useEffect(() => {
    if (!postSubmitting || !onPostBusy) return;
    onPostBusy(order.id, true);
    return () => onPostBusy(order.id, false);
  }, [postSubmitting, onPostBusy, order.id]);
  const fulfillment = order.fulfillment;
  if (!fulfillment || order.demo) return null;
  const fiscalized = fiscalEvidence(order);
  const fiscalNumber = fulfillment.fiscal_number;
  const active = !["completed", "cancelled"].includes(order.status) &&
    !["delivered", "returned", "cancelled"].includes(fulfillment.stage);
  const packedAt = fulfillment.packed_at ? Date.parse(fulfillment.packed_at) : NaN;
  const fiscalOverdue = active && !fiscalized && Number.isFinite(packedAt) && Date.now() - packedAt > 24 * 60 * 60 * 1000;
  const reserved = order.payment_method === "card" && order.payment_status === "authorized";
  const payment = paymentInstruction(order);
  const paymentBlocked = !fulfillment.shipped_at && payment.tone === "hold";
  const reservationBlocked = reserved && paymentBlocked;
  const issue = !fulfillment.shipped_at && supplierIssue(order);
  const blocked = paymentBlocked || issue;
  const packing = active && beforePacking(fulfillment.stage);
  const canPack = canPackOrder(order);
  const showCashier = active && Boolean(fulfillment.packed_at) && !fiscalized && !blocked;
  const currentDocument = order.calculus_export?.document_number;
  const observedOtp = otpObservation(order);
  const localOtp = !automation?.packingEnabled && !observedOtp ? localOtpDraft(order) : null;
  const amount = order.payable_total;
  const amountKnown = typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && order.currency === "RSD";
  const canSetManual = order.status !== "cancelled" &&
    !["cancelled", "returned"].includes(fulfillment.stage) && fulfillment.canManual;
  const deliveredWithoutOtp = fulfillment.stage === "delivered" &&
    !["posted", "manual"].includes(fulfillment.otp_state);
  const shipping = active && ["packed", "fiscalized", "label_created"].includes(fulfillment.stage);
  const waitingForManualLabel = shipping && !fulfillment.shipment_number;
  const allowShipmentPreparation = shipping && fiscalized && !blocked && (fulfillment.canShip || fulfillment.canRecordShipment === true);
  const canEnterShipment = !blocked && fiscalized && Boolean(fulfillment.packed_at) && fulfillment.canRecordShipment === true;
  const canReturnShipment = fulfillment.stage === "shipped" && fulfillment.canReturnShipment === true;
  const postPending = postExpressPending(order);
  const handover = shipping && fiscalized && !postPending && (
    <div className="order-fulfillment-dispatch">
      {waitingForManualLabel && !blocked && <p className="order-fulfillment-note">
        Pripremite adresnicu u Post Express-u ili kod izabranog kurira. Potvrdite tek kad predate paket.
      </p>}
      {!fulfillment.canShip && !blocked && (
        <p className="order-fulfillment-warning">Proverite pakovanje, fiskalni račun i plaćanje pre predaje.</p>
      )}
      <button type="button" className="button button-dark order-fulfillment-primary" disabled={locked || postSubmitting || !fulfillment.canShip || blocked}
        onClick={() => onStage("shipped")}><Truck size={16} aria-hidden="true" /> Predato kuriru</button>
    </div>
  );
  const preparedReturnNote = returnNote.replace(/\s+/g, " ").trim();
  const validReturnNote = preparedReturnNote.length >= 3 && preparedReturnNote.length <= 500 &&
    !/[\u0000-\u001F\u007F-\u009F]/.test(preparedReturnNote);
  const notice = fulfillment.shipment_number && fulfillment.shipment_provider && fulfillment.shipped_at &&
    ["shipped", "delivered"].includes(fulfillment.stage)
    ? `Poštovani, porudžbina ${order.reference} je predata kurirskoj službi ${providerName(fulfillment.shipment_provider)}. Broj pošiljke: ${fulfillment.shipment_number}. Hvala na kupovini! MOBITOK.`
    : null;
  async function copyForCashier() {
    if (!currentDocument) return;
    try {
      await navigator.clipboard.writeText(currentDocument);
      setCopyFeedback("Broj fakture je kopiran.");
    } catch {
      setCopyFeedback("Označite i kopirajte prikazani broj fakture.");
    }
  }

  return (
    <section className="order-fulfillment" aria-labelledby={titleId} data-fulfillment-stage={fulfillment.stage}>
      <div className="order-fulfillment-head">
        <h4 id={titleId}><Truck size={17} aria-hidden="true" /> Isporuka</h4>
        <strong className="order-fulfillment-badge" data-stage={fulfillment.stage}>
          {packing && !canPack ? "Za proveru" : stageLabel[fulfillment.stage]}
        </strong>
      </div>
      <Milestones order={order} fulfillment={fulfillment} />
      {active && issue && <p className="order-fulfillment-warning" role="status">U Nabavci postoji prijavljen problem. Rešite ga pre pakovanja i slanja.</p>}
      {active && paymentBlocked && !reserved && <p className="order-fulfillment-warning" role="status">{payment.label}</p>}
      {reserved && (active || fulfillment.stage === "delivered") && (
        <p className={reservationBlocked || fulfillment.shipped_at ? "order-fulfillment-warning" : "order-fulfillment-note"} role="status">
          {fulfillment.shipped_at
            ? "Paket je predat kuriru bez otkupnine. Ako je iznos i dalje rezervisan, izaberite „Potvrdi naplatu“ u Transakcijama."
            : reservationBlocked
              ? "Nemamo potvrdu važeće rezervacije na kartici. Nemojte slati paket. Proverite stanje u Transakcijama."
              : "Sredstva su rezervisana. Predajte paket bez otkupnine pre " + orderDateTime(fulfillment.cardDispatchUntil!) +
                ". Odmah po predaji proverite naplatu u Transakcijama."}{" "}
          <a href={`/admin?sekcija=transakcije&porudzbina=${encodeURIComponent(order.reference)}`}>Otvori transakciju</a>
        </p>
      )}
      <div className="order-fulfillment-evidence">
        <div>
          <span>Fiskalni račun</span>
          {fiscalized ? <strong data-testid="fulfillment-fiscal-number">{fiscalNumber}</strong>
            : fiscalNumber ? <strong data-testid="fulfillment-fiscal-unmatched">{fiscalNumber} — drugi dokument</strong>
              : <strong>Čeka potvrdu</strong>}
          {fulfillment.fiscal_checked_at && <small>Poslednja provera {orderDateTime(fulfillment.fiscal_checked_at)}</small>}
        </div>
        <div>
          <span>Otpremnica u Calculusu</span>
          <strong data-testid="fulfillment-otp-state">
            {observedOtp ? (observedOtp.linked ? "Povezana sa fakturom" : "Potrebna provera") : otpLabel[fulfillment.otp_state]}
          </strong>
          {fulfillment.otp_document_number && <small>{fulfillment.otp_document_number}</small>}
          {fulfillment.otp_checked_at && <small>Poslednja provera {orderDateTime(fulfillment.otp_checked_at)}</small>}
        </div>
        {fulfillment.shipment_number && <div><span>Broj pošiljke</span><strong>{fulfillment.shipment_number}</strong>
          {fulfillment.shipment_provider && <small>{providerName(fulfillment.shipment_provider)}</small>}
          {fulfillment.shipment_weight_grams != null && <small>Masa paketa {fulfillment.shipment_weight_grams} g</small>}
        </div>}
      </div>
      {fiscalNumber && !fiscalized && (
        <p className="order-fulfillment-warning"><CircleAlert size={16} aria-hidden="true" /> Fiskalni račun pripada drugom dokumentu. Proverite trenutno povezanu fakturu.</p>
      )}
      {fulfillment.fiscal_error && (
        <p className="order-fulfillment-warning" role="status"><CircleAlert size={16} aria-hidden="true" />{fulfillment.fiscal_error}</p>
      )}
      {fiscalOverdue && (
        <p className="order-fulfillment-warning" role="status"><CircleAlert size={16} aria-hidden="true" /> Od pakovanja je prošlo više od 24 sata. Fiskalni račun još nije potvrđen.</p>
      )}
      {fulfillment.otp_error && (
        <p className="order-fulfillment-warning" role="status"><CircleAlert size={16} aria-hidden="true" />{fulfillment.otp_error}</p>
      )}
      {packing && !canPack && !blocked && <p className="order-fulfillment-warning" role="status">Proverite stavke i osvežite porudžbinu pre pakovanja.</p>}
      {packing && canPack && (
        <div className="order-fulfillment-pack">
          <button type="button" className="button button-dark order-fulfillment-primary"
            disabled={locked} onClick={() => onStage("packed")}>
            <PackageCheck size={16} aria-hidden="true" /> Spakovano
          </button>
          <span className="order-fulfillment-note">Potvrdite kada su sve stavke u paketu.</span>
        </div>
      )}
      {fulfillment.shipment_number && handover}
      {(allowShipmentPreparation || canEnterShipment) && (
        <ShipmentPreparation key={JSON.stringify([order.id, fulfillment.shipment_provider, fulfillment.shipment_number,
          fulfillment.shipment_weight_grams, order.customer?.fullName, order.customer?.address, order.customer?.postalCode,
          order.customer?.city, order.customer?.phone, order.payment_method, order.payment_status, order.payable_total])}
          order={order} fulfillment={fulfillment} allowPreparation={allowShipmentPreparation}
          postSubmitting={postSubmitting} setPostSubmitting={setPostSubmitting}
          locked={locked || postSubmitting} onShipment={onShipment} onPrintDispatch={onPrintDispatch} onPrintLabel={onPrintLabel} postExpressApi={postExpressApi} onPostStatus={onPostStatus} />
      )}
      {waitingForManualLabel && handover && (canEnterShipment && fulfillment.canShip ? (
        <details className="order-shipment-manual">
          <summary>Predaja kuriru bez unetog broja</summary>
          {handover}
        </details>
      ) : handover)}
      {fiscalMail}
      {observedOtp && (
        <div data-testid="fulfillment-otp-observation" className={observedOtp.linked ? "order-fulfillment-note" : "order-fulfillment-warning"}>
          <span>
            <strong>{observedOtp.linked ? "Povezana otpremnica · " + observedOtp.document
              : observedOtp.mismatch ? "Otpremnica pripada drugoj fakturi." : "Proverite postojeću otpremnicu u Calculusu."}</strong>
            {!observedOtp.linked && observedOtp.document && " " + observedOtp.document + "."}
            {" "}Proverite vezu i knjiženje u Calculusu pre potvrde ručne obrade. Ne pravite duplikat.
          </span>
        </div>
      )}
      {localOtp && (
        <section className="order-otp-draft" data-testid="local-otp-draft" aria-label="Lokalni nacrt OTP">
          <h5>Lokalni nacrt OTP</h5>
          <p className="order-fulfillment-note">Samo u adminu. {localOtp.reviewOnly
            ? "Proverite postojeću otpremnicu uz fakturu. Ne pravite duplikat."
            : "Pre unosa proverite da li uz fakturu već postoji otpremnica u Calculusu."}</p>
          {localOtp.issue ? <p className="order-fulfillment-warning">{localOtp.issue}</p> : (
            <details>
              <summary>{localOtp.total}</summary>
              <p className="order-fulfillment-note">{currentDocument} · Šifre dobavljača i prodajne cene sa PDV-om</p>
              {localOtp.rows.map((row, index) => <div key={index}>{row}</div>)}
            </details>
          )}
          <CopyText key={localOtp.clipboard} label="Kopiraj OTP nacrt" value={localOtp.clipboard}
            disabled={locked || !localOtp.clipboard} />
        </section>
      )}
      {deliveredWithoutOtp && !observedOtp && (
        <p className="order-fulfillment-warning" role="status"><CircleAlert size={16} aria-hidden="true" /> Porudžbina je isporučena, a otpremnica još nije potvrđena u Calculusu.</p>
      )}
      {canSetManual && !manual && (
        <button type="button" className="button button-light order-fulfillment-secondary" disabled={locked} onClick={() => setManual(true)}>
          Otpremnica urađena ručno
        </button>
      )}
      {canSetManual && manual && (
        <form className="order-fulfillment-manual" onSubmit={async (event) => {
          event.preventDefault();
          if (locked || !note.trim()) return;
          if (await onManual(note.trim())) { setNote(""); setManual(false); }
        }}>
          <label>
            Napomena o ručno urađenoj otpremnici
            <textarea className="field" required maxLength={300} value={note} onChange={(event) => setNote(event.target.value)}
              placeholder="Broj otpremnice ili šta je provereno u Calculusu." />
          </label>
          <div>
            <button type="submit" className="button button-dark" disabled={locked || !note.trim()}>Potvrdi ručnu obradu</button>
            <button type="button" className="button button-light" disabled={locked} onClick={() => { setNote(""); setManual(false); }}>Odustani</button>
          </div>
        </form>
      )}
      {active && fulfillment.canRetry && (
        <button type="button" className="button button-light order-fulfillment-secondary" disabled={locked} onClick={onRetry}>Pokušaj ponovo otpremnicu</button>
      )}
      {showCashier && (
        <div className="order-fulfillment-checklist" aria-label="Kontrolna lista za kasu">
          <h5>Kontrolna lista za kasu</h5>
          <ol>
            <li>Otvorite kasu Online u Calculusu.</li>
            <li>Pronađite fakturu {currentDocument ? <strong>{currentDocument}</strong> : "po referenci porudžbine"}.
              {currentDocument && <button type="button" onClick={() => void copyForCashier()} className="button button-light"> <Clipboard size={14} aria-hidden="true" /> Kopiraj broj za kasu</button>}
            </li>
            {order.payment_method === "ips_qr" && <li><strong>IPS uplata na račun.</strong> Proverite sredstvo plaćanja u kasi pre potvrde, posebno ako piše „Gotovina“.</li>}
            <li>U fakturi izaberite Naplati → Račun.</li>
          </ol>
          <dl>
            <div><dt>Plaćanje u prodavnici</dt><dd>{order.payment_method ? paymentMethodName(order.payment_method) : "Potrebna provera"}</dd></div>
            <div><dt>Sredstvo plaćanja u kasi</dt><dd>Po uputstvu knjigovođe</dd></div>
            <div><dt>Ukupno sa dostavom</dt><dd>{amountKnown ? rsd(amount) : "Potrebna provera iznosa"}</dd></div>
          </dl>
          <p>Potvrdu fiskalizacije možete osvežiti u odeljku Calculus na ovoj porudžbini.</p>
          {copyFeedback && <p aria-live="polite">{copyFeedback}</p>}
        </div>
      )}
      {notice && <CopyText key={notice} value={notice} label="Kopiraj poruku kupcu o slanju" disabled={locked} />}
      {active && fulfillment.canDeliver && (
        <button type="button" className="button button-dark order-fulfillment-primary" disabled={locked} onClick={() => onStage("delivered")}>
          <CheckCircle2 size={16} aria-hidden="true" /> Isporučeno
        </button>
      )}
      {canReturnShipment && !returnForm && (
        <button type="button" className="button button-light order-fulfillment-secondary" disabled={locked} onClick={() => setReturnForm(true)}>
          Kurir vratio paket
        </button>
      )}
      {canReturnShipment && returnForm && (
        <form className="order-fulfillment-manual" onSubmit={async (event) => {
          event.preventDefault();
          if (locked || !validReturnNote) return;
          if (await onShipmentReturn(preparedReturnNote)) { setReturnNote(""); setReturnForm(false); }
        }}>
          <p className="order-fulfillment-note">Potvrdite kada je kurir zaista vratio paket. Naplatu, status porudžbine i stanje paketa proverite zasebno.</p>
          <label>Napomena o vraćenom paketu
            <textarea className="field" required minLength={3} maxLength={500} value={returnNote}
              aria-invalid={Boolean(returnNote.trim()) && !validReturnNote} onChange={(event) => setReturnNote(event.target.value)} disabled={locked} placeholder="Potvrđeni datum, razlog ili podatak sa evidencije kurira." />
          </label>
          <div>
            <button type="submit" className="button button-dark" disabled={locked || !validReturnNote}>Potvrdi povrat paketa</button>
            <button type="button" className="button button-light" disabled={locked} onClick={() => { setReturnNote(""); setReturnForm(false); }}>Odustani</button>
          </div>
        </form>
      )}
      {fulfillment.stage === "returned" && (
        <section className="order-fulfillment-checklist" aria-label="Obrada vraćenog paketa">
          <h5>Obrada vraćenog paketa</h5>
          {fulfillment.shipment_returned_at && <p>Povrat evidentiran {orderDateTime(fulfillment.shipment_returned_at)}</p>}
          {fulfillment.shipment_return_note && <p><strong>Napomena:</strong> {fulfillment.shipment_return_note}</p>}
          <ol>
            <li>Proverite fizički prijem i stanje vraćene robe.</li>
            <li>Uskladite otpremnicu i stanje magacina u Calculusu po uputstvu knjigovođe.</li>
            <li>Proverite naplatu i eventualni storno ili povraćaj novca sa knjigovođom.</li>
          </ol>
        </section>
      )}
      {busy && <p className="order-fulfillment-note" role="status"><LoaderCircle size={15} className="account-spin" aria-hidden="true" /> Čuvanje evidencije…</p>}
      {error && <p className="order-fulfillment-warning" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
    </section>
  );
}
