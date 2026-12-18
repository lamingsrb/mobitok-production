"use client";

import { useId, useState } from "react";
import { CheckCircle2, Clipboard, CircleAlert, LoaderCircle, PackageCheck, Truck } from "lucide-react";
import { orderDateTime, paymentMethodName, rsd } from "./order-print";
import "./order-fulfillment.css";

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
export type OrderFulfillmentState = {
  stage: FulfillmentStage;
  version: number;
  packed_at?: string | null;
  fiscal_number?: string | null;
  fiscal_document_id?: string | null;
  fiscalized_at?: string | null;
  fiscal_checked_at?: string | null;
  fiscal_error?: string | null;
  otp_state: "not_sent" | "queued" | "sending" | "posted" | "review_required" | "manual";
  otp_document_id?: string | null;
  otp_document_number?: string | null;
  otp_error?: string | null;
  shipment_number?: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
  canPack: boolean;
  canShip: boolean;
  canDeliver: boolean;
  canManual: boolean;
  canRetry: boolean;
};

type FulfillmentOrder = {
  id: string;
  reference: string;
  status: string;
  demo: boolean;
  currency: string;
  payable_total?: number | null;
  payment_method?: string | null;
  payment_status?: string | null;
  fulfillment?: OrderFulfillmentState | null;
  calculus_export?: { document_id?: string | null; document_number?: string | null } | null;
};

const stageLabel: Record<FulfillmentStage, string> = {
  awaiting_goods: "Čeka robu",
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
  posted: "Proknjižena",
  review_required: "Potrebna provera",
  manual: "Evidentirana ručna obrada",
};

const shippingFilters = [
  { value: "all", label: "Sve" },
  { value: "goods", label: "Čeka robu" },
  { value: "packing", label: "Za pakovanje" },
  { value: "fiscal", label: "Za fiskalizaciju" },
  { value: "dispatch", label: "Za adresnicu i predaju" },
  { value: "sent", label: "Poslato" },
] as const;

export type ShippingFilter = typeof shippingFilters[number]["value"];

function fiscalEvidence(order: FulfillmentOrder) {
  const fulfillment = order.fulfillment;
  return Boolean(fulfillment?.fiscal_number && fulfillment.fiscal_document_id &&
    fulfillment.fiscal_document_id === order.calculus_export?.document_id);
}

export function filterShippingOrders<T extends FulfillmentOrder>(orders: readonly T[], filter: ShippingFilter): T[] {
  if (filter === "all") return orders.slice();
  return orders.filter((order) => {
    const stage = order.fulfillment?.stage;
    if (!stage || order.demo || order.status === "cancelled") return false;
    if (filter === "sent") return stage === "shipped" || stage === "delivered";
    if (order.status === "completed") return false;
    if (filter === "goods") return stage === "awaiting_goods";
    if (filter === "packing") return stage === "ready_to_pack";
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
  const received = packed || ["ready_to_pack", "packed", "fiscalized", "label_created", "shipped", "delivered"].includes(stage);
  const fiscalized = fiscalEvidence(order);
  const labelCreated = Boolean(fulfillment.shipment_number) || stage === "label_created";
  const shipped = Boolean(fulfillment.shipped_at) || stage === "shipped" || stage === "delivered";
  const delivered = Boolean(fulfillment.delivered_at) || stage === "delivered";
  const steps = [
    { label: "Nabavka", done: received, current: stage === "awaiting_goods" },
    { label: "Primljeno", done: received, current: stage === "ready_to_pack" },
    { label: "Spakovano", done: packed, current: stage === "packed" },
    { label: "Fiskalizovano", done: fiscalized, current: stage === "fiscalized" },
    { label: "Adresnica", done: labelCreated, current: stage === "label_created" },
    { label: "Poslato", done: shipped, current: stage === "shipped" },
    { label: "Isporučeno", done: delivered, current: stage === "delivered" },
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

export default function OrderFulfillment({ order, automation, busy, locked, error, onStage, onManual, onRetry }: {
  order: FulfillmentOrder;
  automation?: CalculusAutomation;
  busy: boolean;
  locked: boolean;
  error?: string;
  onStage: (stage: FulfillmentStageAction) => void;
  onManual: (note: string) => Promise<boolean>;
  onRetry: () => void;
}) {
  const titleId = useId();
  const [manual, setManual] = useState(false);
  const [note, setNote] = useState("");
  const [copyFeedback, setCopyFeedback] = useState("");
  const fulfillment = order.fulfillment;
  if (!fulfillment || order.demo) return null;
  const fiscalized = fiscalEvidence(order);
  const fiscalNumber = fulfillment.fiscal_number;
  const active = !["completed", "cancelled"].includes(order.status) &&
    !["delivered", "returned", "cancelled"].includes(fulfillment.stage);
  const packedAt = fulfillment.packed_at ? Date.parse(fulfillment.packed_at) : NaN;
  const fiscalOverdue = active && !fiscalized && Number.isFinite(packedAt) && Date.now() - packedAt > 24 * 60 * 60 * 1000;
  const showCashier = active && Boolean(fulfillment.packed_at) && !fiscalized;
  const currentDocument = order.calculus_export?.document_number;
  const amount = order.payable_total;
  const amountKnown = typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && order.currency === "RSD";
  const canSetManual = order.status !== "cancelled" &&
    !["cancelled", "returned"].includes(fulfillment.stage) && fulfillment.canManual;
  const deliveredWithoutOtp = fulfillment.stage === "delivered" &&
    !["posted", "manual"].includes(fulfillment.otp_state);
  const shipping = active && ["packed", "fiscalized", "label_created"].includes(fulfillment.stage);
  const waitingForManualLabel = shipping && !fulfillment.shipment_number;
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
        <strong className="order-fulfillment-badge" data-stage={fulfillment.stage}>{stageLabel[fulfillment.stage]}</strong>
      </div>
      <Milestones order={order} fulfillment={fulfillment} />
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
          <strong data-testid="fulfillment-otp-state">{otpLabel[fulfillment.otp_state]}</strong>
          {fulfillment.otp_document_number && <small>{fulfillment.otp_document_number}</small>}
        </div>
        {fulfillment.shipment_number && <div><span>Broj pošiljke</span><strong>{fulfillment.shipment_number}</strong></div>}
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
      {active && fulfillment.stage === "awaiting_goods" && <p className="order-fulfillment-note">Kada sve stavke stignu, evidentirajte prijem u Nabavci.</p>}
      {active && fulfillment.stage === "ready_to_pack" && (
        <button type="button" className="button button-dark order-fulfillment-primary"
          disabled={locked || !fulfillment.canPack} onClick={() => onStage("packed")}>
          <PackageCheck size={16} aria-hidden="true" /> Spakovano
        </button>
      )}
      {active && fulfillment.packed_at && !automation?.packingEnabled && fulfillment.otp_state === "not_sent" && (
        <p className="order-fulfillment-note">Otpremnicu napravite u Calculusu. Automatsko formiranje je na čekanju.</p>
      )}
      {deliveredWithoutOtp && (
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
      {shipping && fiscalized && (
        <div className="order-fulfillment-dispatch">
          {waitingForManualLabel && <p className="order-fulfillment-note">Pripremite adresnicu u Post Express-u pre predaje paketa.</p>}
          {!fulfillment.canShip && (
            <p className="order-fulfillment-warning">Predaja čeka potvrdu prijema robe, fiskalnog računa i uslova plaćanja.</p>
          )}
          <button type="button" className="button button-dark order-fulfillment-primary" disabled={locked || !fulfillment.canShip}
            onClick={() => onStage("shipped")}><Truck size={16} aria-hidden="true" /> Predato kuriru</button>
        </div>
      )}
      {active && fulfillment.canDeliver && (
        <button type="button" className="button button-dark order-fulfillment-primary" disabled={locked} onClick={() => onStage("delivered")}>
          <CheckCircle2 size={16} aria-hidden="true" /> Isporučeno
        </button>
      )}
      {busy && <p className="order-fulfillment-note" role="status"><LoaderCircle size={15} className="account-spin" aria-hidden="true" /> Čuvanje evidencije…</p>}
      {error && <p className="order-fulfillment-warning" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
    </section>
  );
}
