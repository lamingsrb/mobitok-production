"use client";

import { useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  Copy,
  Download,
  FileSpreadsheet,
  LoaderCircle,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import "./order-calculus-export.css";

export type CalculusOrderTransfer = {
  state: "queued" | "sending" | "review_required" | "exported" | "blocked";
  document_id: string | null;
  buyer_status?: "matched" | "created" | "check" | "unconfirmed" | null;
  document_number?: string | null;
  updated_at?: string | null;
  issue?: string | null;
  inspection?: {
    exists: boolean;
    referenceMatches?: boolean;
    fiscalKnown: boolean;
    fiscalNumber: string | null;
    linkedCount: number | null;
    removable: boolean;
    checkedAt?: string | null;
  } | null;
};

type TransferOrder = {
  id: string;
  reference: string;
  customer?: { fullName?: string; address?: string; city?: string; postalCode?: string; phone?: string; email?: string; billingCompany?: unknown };
  status: string;
  demo: boolean;
  currency: string;
  payment_method?: string;
  payment_status?: string;
  calculus_export?: CalculusOrderTransfer | null;
  fulfillment?: { cardDispatchUntil?: string | null; fiscal_document_id?: string | null; fiscal_number?: string | null } | null;
};

const states = {
  ready: {
    label: "Ručno slanje",
    description: "Pošaljite stavke i dostavu u Calculus kao nacrt za dalju obradu.",
    icon: Send,
  },
  queued: {
    label: "U redu za slanje",
    description: "Porudžbina je u redu za prenos. Možete je poslati i ručno.",
    icon: Clock3,
  },
  sending: {
    label: "Slanje u toku",
    description: "Prenos nacrta je u toku. Osvežite pregled za noviji status.",
    icon: Clock3,
  },
  review_required: {
    label: "Potrebna provera",
    description: "Pronađite nacrt u Calculusu po referenci porudžbine i proverite koje stavke su sačuvane.",
    icon: CircleAlert,
  },
  exported: {
    label: "Nacrt u Calculusu",
    description: "Nacrt fakture sa podacima kupca je u Calculusu. Proverite ga i fiskalizujte iz Calculusa.",
    icon: CheckCircle2,
  },
  blocked: {
    label: "Slanje zaustavljeno",
    description: "Porudžbina zahteva proveru pre prenosa u Calculus.",
    icon: CircleAlert,
  },
} as const;

const timestampFormat = new Intl.DateTimeFormat("sr-Latn-RS", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Belgrade",
});

const transferFilters = [
  { value: "all", label: "Sve" },
  { value: "queued", label: "Čekaju ili se šalju" },
  { value: "exported", label: "Sačuvani nacrti" },
  { value: "review", label: "Za proveru" },
] as const;

export type CalculusOrderFilter = typeof transferFilters[number]["value"];

export function CalculusOrderTools({ filter, onFilter, shown, total, downloadable = shown, onDownload, onRefresh, refreshing }: {
  filter: CalculusOrderFilter;
  onFilter: (filter: CalculusOrderFilter) => void;
  shown: number;
  total: number;
  downloadable?: number;
  onDownload: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return (
    <div className="order-calculus-tools">
      <div className="order-calculus-tools__line">
        <div className="order-calculus-tools__filters" role="group" aria-label="Filtriranje po statusu prenosa">
          {transferFilters.map(({ value, label }) => (
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => onFilter(value)}>
              {label}
            </button>
          ))}
        </div>
        <div className="order-calculus-tools__actions">
          <button type="button" className="button" disabled={refreshing} aria-busy={refreshing} onClick={onRefresh}>
            <RefreshCw size={15} className={refreshing ? "account-spin" : undefined} aria-hidden="true" />
            {refreshing ? "Osvežavanje…" : "Osveži"}
          </button>
          <button type="button" className="button" disabled={downloadable === 0} onClick={onDownload}>
            <Download size={15} aria-hidden="true" /> Preuzmi CSV
          </button>
        </div>
      </div>
      <p role="status">Prikazano {shown} od {total} porudžbina. CSV obuhvata stvarne porudžbine iz trenutnog prikaza, među poslednjih 100 porudžbina.</p>
    </div>
  );
}

// Isto pravilo kao public._calculus_order_eligible u bazi.
function transferEligible(order: TransferOrder) {
  return !order.demo && order.currency === "RSD" && (order.status === "received" || order.status === "reviewing") && (
    (order.payment_method === "cod" && order.payment_status === "unpaid") ||
    (order.payment_method === "card" && order.payment_status === "authorized" &&
      Date.parse(order.fulfillment?.cardDispatchUntil ?? "") > Date.now()) ||
    ((order.payment_method === "card" || order.payment_method === "ips_qr") && order.payment_status === "paid"));
}

export function OrderCalculusExport({ order, savingId, enabled = true, error, send, remove, inspect }: {
  order: TransferOrder;
  savingId: string | null;
  enabled?: boolean;
  error?: string;
  send: () => void;
  remove?: () => void;
  inspect?: () => void;
}) {
  const [copyFeedback, setCopyFeedback] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const transfer = order.calculus_export;
  const eligible = transferEligible(order);
  const sending = savingId === `calculus-${order.id}`;
  const removing = savingId === `calculus-remove-${order.id}`;
  const inspecting = savingId === `calculus-inspect-${order.id}`;
  const inspection = transfer?.inspection;
  const verifiedDocument = Boolean(inspection?.exists && inspection.referenceMatches !== false);
  const storedFiscalNumber = transfer?.document_id && transfer.document_id === order.fulfillment?.fiscal_document_id
    ? order.fulfillment?.fiscal_number : null;
  const fiscalNumber = (verifiedDocument ? inspection?.fiscalNumber : null) || storedFiscalNumber;
  const linkedCount = verifiedDocument ? inspection?.linkedCount : null;
  const removable = Boolean(enabled && remove && transfer?.document_id &&
    (transfer.state === "exported" || transfer.state === "review_required") && !fiscalNumber &&
    (!inspection || (verifiedDocument && inspection.removable && inspection.fiscalKnown && !fiscalNumber && linkedCount === 0)));
  const manualAvailable = enabled && eligible && (!transfer || transfer.state === "queued" || transfer.state === "blocked");
  if (!transfer && (!enabled || (!eligible && !error))) return null;

  const state = sending ? "sending" : transfer?.state ?? "ready";
  const { label, description, icon: Icon } = states[state];
  const customer = order.customer;
  const buyer = transfer?.buyer_status;
  const needsCheck = buyer === "check" || buyer === "unconfirmed";
  const documentId = transfer?.document_id;
  const documentNumber = transfer?.document_number;
  const updatedAt = transfer?.updated_at;
  const timestamp = updatedAt && Number.isFinite(Date.parse(updatedAt))
    ? timestampFormat.format(new Date(updatedAt))
    : null;
  const checkedAt = inspection?.checkedAt;
  const checkedTimestamp = checkedAt && Number.isFinite(Date.parse(checkedAt))
    ? timestampFormat.format(new Date(checkedAt))
    : null;

  async function copy(value: string, success: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyFeedback(success);
    } catch {
      setCopyFeedback(`Označite i kopirajte podatke ručno.`);
    }
  }

  return (
    <div className="account-calculus-export order-calculus" data-calculus-state={state}>
      <div className="order-calculus__head">
        <strong><FileSpreadsheet size={17} aria-hidden="true" />Calculus</strong>
        <span className="order-calculus__badge"><Icon size={14} aria-hidden="true" />{inspection && !verifiedDocument ? "Potrebna provera" : fiscalNumber ? "Fiskalizovano" : label}</span>
      </div>
      <p className="order-calculus__status" role="status">
        {state === "queued" && !eligible
          ? "Porudžbina trenutno nema uslove za slanje u Calculus."
          : state === "queued" && !enabled
            ? "Porudžbina je u redu za prenos. Slanje je trenutno isključeno."
            : state === "blocked" && transfer?.issue ? transfer.issue
              : inspection && !verifiedDocument ? "Dokument zahteva proveru u Calculusu."
                : fiscalNumber ? "Fiskalni račun je evidentiran u Calculusu." : description}
        {documentNumber
          ? <> Dokument <strong data-testid="calculus-document-number">{documentNumber}</strong> (ID {documentId}).</>
          : documentId && <> ID dokumenta {documentId}.</>}
      </p>
      {customer && !customer.billingCompany && documentId && order.status !== "cancelled" && (
        <div className="order-calculus__buyer">
          <p className={needsCheck ? "order-calculus__warning" : "order-calculus__status"}>
            <strong>{buyer === "created" ? "Otvoren novi komitent" : buyer === "matched" ? "Pronađen postojeći komitent"
              : needsCheck ? "Proverite komitenta u Calculusu" : "Kupac iz porudžbine"}</strong> · {customer.fullName}
            {needsCheck && <> · Nacrt je pripremljen sa zajedničkim kupcem.
              {buyer === "unconfirmed" && " Proverite da li kartica već postoji pre novog unosa."}</>}
          </p>
          <details>
            <summary>Podaci za komitenta i slanje računa</summary>
            <p>{customer.address}, {customer.postalCode} {customer.city} · {customer.phone}</p>
            <p>{customer.email}</p>
            <button type="button" onClick={() => void copy([customer.fullName, customer.address,
              [customer.postalCode, customer.city].filter(Boolean).join(" "), customer.phone, customer.email]
              .filter(Boolean).join("\n"), "Podaci kupca su kopirani.")}><Copy size={14}/> Kopiraj podatke kupca</button>
            <p>Pre slanja iz Calculusa proverite ime i mejl na fakturi. Ako koristite PDF + E-mail, preskočite slanje sa sajta.</p>
          </details>
        </div>
      )}
      {order.status === "cancelled" && transfer && transfer.state !== "blocked" && transfer.state !== "queued" && (
        <p className="order-calculus__warning">
          Porudžbina je otkazana. Sistem proverava da li nacrt sme da se obriše. Završeni, proknjiženi,
          fiskalizovani i povezani dokumenti zahtevaju postupak storniranja sa knjigovođom.
        </p>
      )}
      {inspection && (
        <div className="order-calculus__inspection" aria-live="polite">
          {!inspection.exists ? (
            <p className="order-calculus__warning">Dokument nije pronađen u Calculusu. Proverite ga u Calculusu po referenci porudžbine.</p>
          ) : !verifiedDocument ? (
            <p className="order-calculus__warning">Povezanost sa ovom porudžbinom nije potvrđena. Proverite dokument u Calculusu.</p>
          ) : (
            <>
              <p className="order-calculus__status">
                {fiscalNumber ? <>Broj fiskalnog računa <strong data-testid="calculus-fiscal-number">{fiscalNumber}</strong>.</>
                  : inspection.fiscalKnown ? "Fiskalni račun još nije evidentiran." : "Podatak o fiskalnom računu trenutno nije potvrđen."}
              </p>
              <p className="order-calculus__status">
                {linkedCount === null || linkedCount === undefined ? "Veze sa dokumentima trenutno nisu potvrđene."
                  : <span data-testid="calculus-linked-count">Vezani dokumenti ({linkedCount})</span>}
              </p>
              {!inspection.removable && (
                <p className="order-calculus__warning">Brisanje dokumenta je blokirano. Proverite sa knjigovođom potreban postupak.</p>
              )}
            </>
          )}
          {checkedTimestamp && <p className="order-calculus__time">Provereno u Calculusu <time dateTime={checkedAt ?? undefined}>{checkedTimestamp}</time></p>}
        </div>
      )}
      {timestamp && <p className="order-calculus__time">Ažurirano <time dateTime={updatedAt ?? undefined}>{timestamp}</time></p>}
      {(transfer || manualAvailable) && (
        <div className="order-calculus__actions">
          {manualAvailable && (
            <button
              className="button button-dark order-calculus__send"
              type="button"
              disabled={!!savingId}
              aria-busy={sending}
              onClick={send}
            >
              {sending ? <LoaderCircle size={16} className="account-spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
              {sending ? "Slanje nacrta…" : "Pošalji nacrt u Calculus"}
            </button>
          )}
          {transfer && (
            <button className="button order-calculus__copy" type="button"
              onClick={() => void copy(order.reference, "Referenca porudžbine je kopirana.")}>
              <Copy size={15} aria-hidden="true" /> Kopiraj referencu
            </button>
          )}
          {documentId && (
            <button className="button order-calculus__copy" type="button"
              onClick={() => void copy(documentNumber || documentId, documentNumber ? "Broj dokumenta je kopiran." : "ID dokumenta je kopiran.")}>
              <Copy size={15} aria-hidden="true" /> {documentNumber ? "Kopiraj broj dokumenta" : "Kopiraj ID"}
            </button>
          )}
          {documentId && enabled && inspect && (
            <button className="button order-calculus__inspect" type="button" disabled={!!savingId}
              aria-busy={inspecting} onClick={() => { setConfirmRemove(false); inspect(); }}>
              {inspecting ? <LoaderCircle size={15} className="account-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
              {inspecting ? "Provera u toku…" : "Proveri sada"}
            </button>
          )}
          {removable && !confirmRemove && (
            <button className="button order-calculus__remove" type="button" disabled={!!savingId}
              onClick={() => setConfirmRemove(true)}>
              <Trash2 size={15} aria-hidden="true" /> Obriši nacrt iz Calculusa
            </button>
          )}
        </div>
      )}
      {removable && confirmRemove && (
        <div className="order-calculus__confirm" role="group" aria-label="Potvrda brisanja nacrta">
          <p>
            Nacrt {documentNumber || documentId} može se obrisati tek posle provere da li je nezavršen, bez knjiženja,
            fiskalnog računa i vezanih dokumenata.
            Posle izmene porudžbine nacrt se pravi ponovo.
          </p>
          <button className="button button-dark" type="button" disabled={!!savingId} aria-busy={removing}
            onClick={() => { setConfirmRemove(false); remove?.(); }}>
            {removing ? <LoaderCircle size={15} className="account-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
            Potvrdi brisanje
          </button>
          <button className="button" type="button" onClick={() => setConfirmRemove(false)}>Odustani</button>
        </div>
      )}
      <p className="order-calculus__copy-feedback" aria-live="polite">{removing ? "Brisanje nacrta iz Calculusa…" : copyFeedback}</p>
      {error && error !== transfer?.issue && <p className="order-calculus__warning" role="alert">{error}</p>}
    </div>
  );
}

export default OrderCalculusExport;
