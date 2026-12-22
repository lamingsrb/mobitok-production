"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Copy,
  Download,
  Info,
  Layers3,
  LoaderCircle,
  Package,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Truck,
  TriangleAlert,
} from "lucide-react";
import { prikazIznosa } from "@/lib/pricing";
import SupplierSourceEditor from "./supplier-source-editor";
import ProcurementFulfillment from "./procurement-fulfillment";
import {
  PrintButton,
  ShippingDetails,
  addressLines,
  paymentInstruction,
  paymentMethodName,
  useOrderPrint,
  type PrintOrder,
  type ShippingCustomer,
} from "./order-print";
import "./procurement-panel.css";

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;

// Oznaka dobavljaca u krugu: kratka, a ne prva tri slova naziva ("MS ", "DIG").
const supplierMarks: Record<string, string> = { trig: "3G", msmobile: "MS", dv: "DV" };
const supplierMark = (code: string, label: string) =>
  supplierMarks[code] ?? label.slice(0, 3).toUpperCase();
type ProcurementStatus =
  | "pending"
  | "ordered"
  | "confirmed"
  | "partially_received"
  | "received"
  | "issue"
  | "cancelled";
// Feedback 10.12.2026: četiri koraka jednim klikom, pored svake nabavke.
type ProcurementStage = "reviewed" | "ordered" | "sent" | "received";
const stageOrder: ProcurementStage[] = ["reviewed", "ordered", "sent", "received"];
const stageLabels: Record<ProcurementStage, string> = {
  reviewed: "Pregledano",
  ordered: "Poručeno",
  sent: "Poslato",
  received: "Primljeno",
};
type ProcurementItem = {
  id: string;
  product_id: string;
  name: string;
  quantity: number;
  received_quantity: number;
  unit_price: number;
  line_total: number;
  stock_confirmation_required?: boolean;
  supplier_sku: string | null;
  supplier_unit_cost: number | null;
  supplier_cost_currency: string | null;
  supplier_price_includes_vat: boolean | null;
};
type ProcurementGroup = {
  id: string;
  order_id: string;
  supplier: string;
  supplier_label: string;
  status: ProcurementStatus;
  version: number;
  supplier_reference: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
  ordered_at: string | null;
  received_at: string | null;
  reviewed_at?: string | null;
  demo: boolean;
  order: {
    id: string;
    reference: string;
    status: string;
    customer?: ShippingCustomer;
    total: number;
    currency: string;
    created_at: string;
    payment_method?: string | null;
    payment_status?: string | null;
    fulfillment?: PrintOrder["fulfillment"];
    subtotal?: number | null;
    discount_percent?: number | null;
    delivery_fee_snapshot?: number | null;
    payable_total?: number | null;
  };
  items: ProcurementItem[];
  nextAction: string;
  warnings: string[];
  allowedTransitions: ProcurementStatus[];
  stage?: ProcurementStage | null;
  quickStages?: ProcurementStage[];
};
type SupplierOverview = {
  supplier: string;
  label: string;
  enabled: boolean;
  configured: boolean;
  catalog_enabled: boolean;
  price_currency: "RSD" | "EUR" | "USD" | null;
  price_includes_vat: boolean | null;
  fulfillment_mode: "manual";
  stock_max_age_hours: number;
  safety_stock: number;
  lead_time_days: number | null;
  priority: number;
  lastSync: {
    status?: string;
    finished_at?: string | null;
    started_at?: string;
    error?: string | null;
  } | null;
  price_field: "Price" | "ClientPrice" | null;
  syncRequired?: boolean;
  status: "ready" | "stale" | "unconfigured" | "disabled" | "needs_setup";
  productCount: number | null;
  availableCount: number | null;
  warnings: string[];
};
type CountedSupplier = SupplierOverview & { productCount: number; availableCount: number };
type ProcurementData = {
  orders: ProcurementGroup[];
  suppliers: SupplierOverview[];
  summary: Record<ProcurementStatus | "demo" | "total", number>;
  demo: boolean;
  hasMore: boolean;
  offset: number;
  totalCount: number;
};
type CatalogPreview = {
  supplier: string;
  hasMore: boolean;
  items: {
    supplier_sku: string;
    name: string;
    price: number | null;
    client_price: number | null;
    stock: number | null;
    available: boolean;
    stock_status: string | null;
    currency: string | null;
  }[];
};
const statuses: Record<ProcurementStatus, string> = {
  pending: "Za nabavku",
  ordered: "Poručeno",
  // Interno stanje "confirmed" je korak Poslato: dobavljač je poslao robu.
  confirmed: "Poslato",
  partially_received: "Delimično primljeno",
  received: "Primljeno",
  issue: "Potrebna provera",
  cancelled: "Otkazano",
};
const supplierStatuses: Record<SupplierOverview["status"], string> = {
  ready: "Katalog spreman",
  stale: "Podaci zastareli",
  unconfigured: "Čeka povezivanje",
  disabled: "Izvor isključen",
  needs_setup: "Potrebna podešavanja",
};
function money(value: number | null, currency: string | null) {
  if (value === null || !currency || !Number.isFinite(Number(value)))
    return "Nije potvrđeno";
  return `${prikazIznosa(Number(value))} ${currency}`;
}
function dateTime(value?: string | null) {
  if (!value || Number.isNaN(new Date(value).getTime())) return "Nema podatka";
  return new Intl.DateTimeFormat("sr-Latn-RS", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}
function quantity(group: ProcurementGroup) {
  return group.items.reduce((sum, item) => sum + item.quantity, 0);
}
function costTotals(group: ProcurementGroup) {
  const totals: Record<string, number> = {};
  let missing = 0;
  for (const item of group.items) {
    if (item.supplier_unit_cost === null || !item.supplier_cost_currency) {
      missing++;
      continue;
    }
    totals[item.supplier_cost_currency] =
      (totals[item.supplier_cost_currency] ?? 0) +
      Number(item.supplier_unit_cost) * item.quantity;
  }
  return { totals, missing };
}
function handoffText(group: ProcurementGroup) {
  return [
    group.demo
      ? "TEST PORUDŽBINA — NE SLATI DOBAVLJAČU"
      : `Lista za nabavku · ${group.supplier_label}`,
    `Porudžbina: ${group.order.reference}`,
    ...group.items.map(
      (item) =>
        `${item.quantity} × ${item.name} | Šifra: ${item.supplier_sku || "NIJE POTVRĐENA"}`,
    ),
    "Molimo potvrdu dostupnosti, konačne cene i roka isporuke.",
  ].join("\n");
}
// Feedback 11.12.2026: nalog za slanje prikazuje celu porudžbinu kupca, sa artiklima
// svih dobavljača, a ne samo deo koji se nabavlja kod izabranog dobavljača.
function printableOrder(group: ProcurementGroup, groups: ProcurementGroup[]): PrintOrder {
  const related = groups.filter((candidate) => candidate.order_id === group.order_id);
  const parts = related.some((candidate) => candidate.id === group.id) ? related : [group, ...related];
  return {
    reference: group.order.reference,
    created_at: group.order.created_at,
    demo: group.demo,
    status: group.order.status,
    customer: group.order.customer,
    payment_method: group.order.payment_method ?? null,
    payment_status: group.order.payment_status ?? null,
    fulfillment: group.order.fulfillment,
    subtotal: group.order.subtotal ?? null,
    discount_percent: group.order.discount_percent ?? null,
    total: Number(group.order.total),
    delivery_fee_snapshot: group.order.delivery_fee_snapshot ?? null,
    payable_total: group.order.payable_total ?? null,
    items: parts.flatMap((part) => part.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unit_price: Number(item.unit_price),
      line_total: Number(item.line_total),
      supplier: part.supplier,
      supplier_label: part.supplier_label,
      supplier_sku: item.supplier_sku,
      stock_confirmation_required: item.stock_confirmation_required,
    }))),
  };
}
function uniqueOrders(groups: ProcurementGroup[], all: ProcurementGroup[]) {
  const seen = new Set<string>();
  return groups.filter((group) => {
    if (seen.has(group.order_id)) return false;
    seen.add(group.order_id);
    return true;
  }).map((group) => printableOrder(group, all));
}
function csvCell(value: unknown) {
  const raw = String(value ?? "");
  const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}
function exportGroup(group: ProcurementGroup) {
  const shipping = printableOrder(group, [group]);
  const payment = paymentInstruction(shipping);
  const customer = group.order.customer;
  const recipient = [customer?.fullName, customer?.billingCompany?.name, ...addressLines(customer)]
    .filter(Boolean).join(", ");
  const rows: unknown[][] = [
    [
      group.demo ? "TEST PORUDŽBINA — NE SLATI DOBAVLJAČU" : "LISTA ZA NABAVKU",
      "Nabavne cene su snimak u trenutku kupovine; potvrditi kod dobavljača.",
    ],
    [
      "Porudžbina",
      "Dobavljač",
      "Šifra dobavljača",
      "Artikal",
      "Količina",
      "Nabavna cena/kom",
      "Valuta",
      "PDV uključen",
      "Cena za kupca/kom",
      "Kupac",
      "Adresa za slanje",
      "Telefon",
      "Plaćanje",
      "Za naplatu",
    ],
    ...group.items.map((item) => [
      group.order.reference,
      group.supplier_label,
      item.supplier_sku,
      item.name,
      item.quantity,
      item.supplier_unit_cost,
      item.supplier_cost_currency,
      item.supplier_price_includes_vat === null
        ? "Nije potvrđeno"
        : item.supplier_price_includes_vat
          ? "Da"
          : "Ne",
      item.unit_price,
      customer?.fullName ?? "",
      recipient,
      customer?.phone ?? "",
      `${paymentMethodName(group.order.payment_method)} — ${payment.label}`,
      payment.collect === null ? "Ne slati" : `${payment.collect} RSD`,
    ]),
  ];
  const blob = new Blob(
    ["\uFEFF" + rows.map((row) => row.map(csvCell).join(";")).join("\r\n")],
    { type: "text/csv;charset=utf-8" },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download =
    `${group.demo ? "TEST-" : ""}nabavka-${group.order.reference}-${group.supplier}.csv`.replace(
      /[^a-zA-Z0-9._-]/g,
      "_",
    );
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Status({ status, reviewed = false }: { status: ProcurementStatus; reviewed?: boolean }) {
  const isReviewed = status === "pending" && reviewed;
  return (
    <span className={`proc-status is-${isReviewed ? "reviewed" : status}`}>
      <span />
      {isReviewed ? stageLabels.reviewed : statuses[status] ?? status}
    </span>
  );
}
function stageIndex(group: ProcurementGroup) {
  return group.stage ? stageOrder.indexOf(group.stage) : -1;
}
function StageButtons({
  group,
  busy,
  onStage,
  size = "row",
}: {
  group: ProcurementGroup;
  busy: boolean;
  onStage: (group: ProcurementGroup, stage: ProcurementStage) => void;
  size?: "row" | "detail";
}) {
  const current = stageIndex(group);
  const allowed = group.quickStages ?? [];
  const realReceiptRecorded = !group.demo && group.items.some((item) => item.received_quantity > 0);
  return (
    <div
      className={`proc-stage-bar is-${size}`}
      role="group"
      aria-label={`Status nabavke ${group.order.reference} · ${group.supplier_label}`}
    >
      {stageOrder.map((stage, index) => {
        const done = index <= current;
        const active = index === current;
        const receiptEntry = stage === "received" && !group.demo;
        const canReceive = !["completed", "cancelled"].includes(group.order.status) &&
          ["ordered", "confirmed", "partially_received"].includes(group.status) &&
          group.items.some((item) => item.received_quantity < item.quantity) &&
          !group.warnings.some((warning) => warning.startsWith("Plaćanje"));
        const issueRecovery = group.status === "issue" && !group.demo;
        const available = !issueRecovery && (receiptEntry ? canReceive : !realReceiptRecorded && allowed.includes(stage));
        return (
          <button
            key={stage}
            type="button"
            className={`proc-stage${done ? " is-done" : ""}${active ? " is-current" : ""}`}
            aria-pressed={active}
            disabled={busy || !available}
            title={
              available
                ? receiptEntry ? "Otvori evidenciju prijema robe" : undefined
                : issueRecovery ? "Najpre označite da je problem rešen."
                : !receiptEntry && realReceiptRecorded ? "Prijem je evidentiran. Raniji koraci su zaključani."
                : receiptEntry && group.status === "received" ? "Sva roba je evidentirana kao primljena."
                : stage !== "reviewed" && group.warnings.some((warning) => warning.startsWith("Plaćanje"))
                  ? "Najpre sačekajte potvrdu plaćanja."
                  : "Ovaj korak trenutno nije dostupan."
            }
            onClick={() => onStage(group, stage)}
          >
            {done ? <Check size={size === "row" ? 13 : 15} aria-hidden="true" /> : <span aria-hidden="true" />}
            {stageLabels[stage]}
          </button>
        );
      })}
    </div>
  );
}

export default function ProcurementPanel({ api }: { api: Api }) {
  const [data, setData] = useState<ProcurementData | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [messageWarning, setMessageWarning] = useState(false);
  const [view, setView] = useState<"queue" | "suppliers" | "purchase" | "receipts">("queue");
  const [receiptFocusId, setReceiptFocusId] = useState<string | null>(null);
  const [fulfillmentRefresh, setFulfillmentRefresh] = useState(0);
  const [fulfillmentSaving, setFulfillmentSaving] = useState(false);
  const clearReceiptFocus = useCallback(() => setReceiptFocusId(null), []);
  const fulfillmentChanged = useCallback(() => {
    setOffset(0);
    setSelectedId(null);
    setMobileDetail(false);
  }, []);
  const [orderMode, setOrderMode] = useState<"real" | "demo">("real");
  const [filter, setFilter] = useState("active");
  const [supplier, setSupplier] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [offset, setOffset] = useState(0);
  const requestId = useRef(0);
  const detailRef = useRef<HTMLElement>(null);
  const { printOrders, view: printView } = useOrderPrint();

  const load = useCallback(async () => {
    const current = ++requestId.current;
    if (view === "purchase" || view === "receipts") {
      setBusy(false);
      setError("");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api<ProcurementData>(
        `/api/admin/procurement?offset=${offset}&supplierStats=${view === "suppliers" ? "1" : "0"}`,
      );
      if (current === requestId.current) {
        if (view === "suppliers" && result.suppliers.some((source) => typeof source.productCount !== "number" || typeof source.availableCount !== "number")) {
          throw new Error("Statistika dobavljača trenutno nije dostupna. Osvežite podatke.");
        }
        setData(result);
      }
    } catch (err) {
      if (current === requestId.current)
        setError(
          err instanceof Error
            ? err.message
            : "Nabavka trenutno nije dostupna.",
        );
    } finally {
      if (current === requestId.current) setBusy(false);
    }
  }, [api, offset, view]);
  useEffect(() => {
    void load();
    return () => {
      requestId.current++;
    };
  }, [load]);

  const suppliersWithStats = (data?.suppliers ?? []).filter((source): source is CountedSupplier =>
    typeof source.productCount === "number" && typeof source.availableCount === "number");
  const supplierStatsReady = Boolean(data && suppliersWithStats.length === data.suppliers.length);

  const modeOrders = useMemo(
    () =>
      (data?.orders ?? []).filter(
        (group) => group.demo === (orderMode === "demo"),
      ),
    [data, orderMode],
  );
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("sr-Latn");
    return modeOrders.filter((group) => {
      const matchesStatus =
        filter === "all" ||
        (filter === "active"
          ? !["received", "cancelled"].includes(group.status)
          : group.status === filter);
      const matchesSupplier = supplier === "all" || group.supplier === supplier;
      const haystack = [
        group.order.reference,
        group.order.customer?.fullName,
        group.order.customer?.city,
        group.order.customer?.phone,
        group.supplier_label,
        ...group.items.flatMap((item) => [item.name, item.supplier_sku]),
      ]
        .join(" ")
        .toLocaleLowerCase("sr-Latn");
      return (
        matchesStatus && matchesSupplier && (!query || haystack.includes(query))
      );
    });
  }, [modeOrders, filter, supplier, search]);
  const selected =
    filtered.find((group) => group.id === selectedId) ?? filtered[0] ?? null;
  const realCount = data?.orders.filter((group) => !group.demo).length ?? 0;
  const demoCount = data?.orders.filter((group) => group.demo).length ?? 0;

  // Jedan klik menja korak. Povratak na raniji korak (ispravka greške) traži potvrdu
  // jer briše datum poručivanja ili prijema.
  async function setStage(group: ProcurementGroup, stage: ProcurementStage) {
    if (saving || group.stage === stage) return;
    if (!group.demo && stage !== "received" && group.items.some((item) => item.received_quantity > 0)) return;
    if (stage === "received" && !group.demo) {
      setSelectedId(null);
      setMobileDetail(false);
      setReceiptFocusId(group.id);
      setView("receipts");
      return;
    }
    const label = stageLabels[stage];
    if (
      stageOrder.indexOf(stage) < stageIndex(group) &&
      !window.confirm(`Vratiti nabavku ${group.order.reference} (${group.supplier_label}) na „${label}“?`)
    )
      return;
    setSaving(group.id);
    setError("");
    setMessage("");
    setMessageWarning(false);
    try {
      await api("/api/admin/procurement", {
        method: "PATCH",
        body: JSON.stringify({
          action: "set_stage",
          id: group.id,
          version: group.version,
          stage,
        }),
      });
      setMessage(
        group.demo
          ? `Test nabavka ${group.order.reference}: ${label}. Ništa nije poslato dobavljaču.`
          : `${group.order.reference} · ${group.supplier_label}: ${label}.`,
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Status nije sačuvan. Osvežite podatke i pokušajte ponovo.",
      );
    } finally {
      setSaving(null);
    }
  }
  async function resolveIssue(group: ProcurementGroup) {
    if (saving || group.demo || group.status !== "issue") return;
    setSaving(group.id);
    setError("");
    setMessage("");
    setMessageWarning(false);
    try {
      await api("/api/admin/procurement", {
        method: "PATCH",
        body: JSON.stringify({ action: "resolve_issue", id: group.id, version: group.version }),
      });
      setMessage("Problem je rešen. Evidentirane količine prijema su sačuvane.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Problem nije označen kao rešen. Osvežite podatke i pokušajte ponovo.");
    } finally {
      setSaving(null);
    }
  }
  // Problem i otkazivanje i dalje idu kroz postojeću evidenciju, sa obaveznom napomenom.
  async function updateGroup(
    group: ProcurementGroup,
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const status = submitter?.value as ProcurementStatus | undefined;
    if (status !== "issue" && status !== "cancelled") return;
    if (
      status === "cancelled" &&
      !window.confirm(`Otkazati nabavku ${group.order.reference} kod dobavljača ${group.supplier_label}?`)
    )
      return;
    const form = new FormData(event.currentTarget);
    setSaving(group.id);
    setError("");
    setMessage("");
    setMessageWarning(false);
    try {
      await api("/api/admin/procurement", {
        method: "PATCH",
        body: JSON.stringify({
          action: "update_procurement",
          id: group.id,
          version: group.version,
          status,
          note: String(form.get("note") || "").trim(),
        }),
      });
      setMessage(
        group.demo
          ? "Demo status je sačuvan. Ništa nije poslato dobavljaču."
          : status === "cancelled"
            ? "Nabavka je otkazana i ostaje u evidenciji pod „Svi statusi“."
            : "Problem je zabeležen. Kada se reši, izaberite „Problem rešen“.",
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Status nije sačuvan. Osvežite podatke i pokušajte ponovo.",
      );
    } finally {
      setSaving(null);
    }
  }
  async function updateSupplier(
    source: SupplierOverview,
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(source.supplier);
    setError("");
    setMessage("");
    try {
      const result = await api<{
        result?: { warning?: string; syncRequired?: boolean };
      }>("/api/admin/procurement", {
        method: "PATCH",
        body: JSON.stringify({
          action: "update_supplier_settings",
          supplier: source.supplier,
          priceCurrency: form.get("priceCurrency") || null,
          priceField:
            source.supplier === "trig"
              ? form.get("priceField") || null
              : source.price_field,
          priceIncludesVat:
            form.get("priceIncludesVat") === ""
              ? null
              : form.get("priceIncludesVat") === "true",
          catalogEnabled: form.get("catalogEnabled") === "on",
          stockMaxAgeHours: Number(form.get("stockMaxAgeHours")),
          safetyStock: Number(form.get("safetyStock")),
          priority: Number(form.get("priority")),
          leadTimeDays:
            form.get("leadTimeDays") === ""
              ? null
              : Number(form.get("leadTimeDays")),
        }),
      });
      setMessageWarning(Boolean(result.result?.warning || result.result?.syncRequired));
      setMessage(
        result.result?.warning ||
          (result.result?.syncRequired
            ? `Podešavanja za ${source.label} su sačuvana. Pre objave pokrenite novu sinhronizaciju, pa uključite katalog.`
            : `Podešavanja za ${source.label} su sačuvana.`),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Podešavanja nisu sačuvana.",
      );
    } finally {
      setSaving(null);
    }
  }
  async function syncCatalog() {
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{
        reports: { supplier: string; status: string; itemsInSource?: number; error?: string }[];
      }>("/api/cron/supplier-sync", { method: "POST" });
      // Uspesno osvezen izvor moze da nosi gresku objave kataloga; i ona se prikazuje.
      setMessageWarning(!result.reports?.length || result.reports.some(report => report.status !== "ok" || Boolean(report.error)));
      setMessage(
        result.reports?.length
          ? result.reports
              .map(
                (report) =>
                  `${report.supplier}: ${report.status === "ok" ? `osveženo (${report.itemsInSource ?? 0} artikala)` : report.status === "skipped" ? "preskočeno" : "osvežavanje nije uspelo"}${report.error ? ` (${report.error})` : ""}`,
              )
              .join(" · ")
          : "Nema izvora spremnih za osvežavanje.",
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Osvežavanje nije potvrđeno. Proverite status dobavljača pre ponovnog pokušaja.",
      );
    } finally {
      setSyncing(false);
    }
  }
  function selectGroup(id: string) {
    setSelectedId(id);
    setMobileDetail(true);
    window.requestAnimationFrame(() => {
      detailRef.current?.focus({ preventScroll: true });
      if (window.matchMedia("(max-width: 760px)").matches)
        detailRef.current?.scrollIntoView({
          block: "start",
          behavior: "instant",
        });
    });
  }
  const metrics = [
    {
      label: "Čeka nabavku",
      value: modeOrders.filter((group) => group.status === "pending").length,
      icon: ClipboardList,
      kind: "pending",
    },
    {
      label: "Kod dobavljača",
      value: modeOrders.filter((group) =>
        ["ordered", "confirmed", "partially_received"].includes(group.status),
      ).length,
      icon: Truck,
      kind: "ordered",
    },
    {
      label: "Za proveru",
      value: modeOrders.filter(
        (group) =>
          group.status === "issue" ||
          (group.warnings.length > 0 &&
            !["received", "cancelled"].includes(group.status)),
      ).length,
      icon: TriangleAlert,
      kind: "issue",
    },
    {
      label: "Primljeno",
      value: modeOrders.filter((group) => group.status === "received").length,
      icon: CheckCircle2,
      kind: "received",
    },
  ];

  return (
    <div className="procurement-panel">
      <div className="proc-intro">
        <div>
          <span className="proc-eyebrow">
            <Layers3 size={15} /> NABAVKA BEZ PREKLAPANJA
          </span>
          <h2>
            Jedna porudžbina.
            <br />
            <span>Jasan sledeći korak.</span>
          </h2>
          <p>
            Sistem razdvaja artikle po dobavljaču. Vi dobijate spremne liste i
            pratite svaki deo do prijema.
          </p>
        </div>
        <div className="proc-flow" aria-label="Tok nabavke">
          <span>
            <ClipboardList size={18} /> Priprema
          </span>
          <ChevronRight size={15} />
          <span>
            <Truck size={18} /> Dobavljač
          </span>
          <ChevronRight size={15} />
          <span>
            <Package size={18} /> Prijem
          </span>
        </div>
      </div>
      {demoCount > 0 && (
        <div className="proc-banner is-demo">
          <ShieldCheck size={20} />
          <div>
            <strong>Postoje test porudžbine</strong>
            <p>
              Test porudžbine su odvojene od stvarne nabavke. Ne pokreću
              naplatu, slanje dobavljaču ni isporuku.
            </p>
          </div>
        </div>
      )}
      <div className="proc-toolbar">
        <div
          className="proc-view-switch"
          role="group"
          aria-label="Prikaz nabavke"
        >
          <button
            type="button"
            aria-pressed={view === "queue"}
            disabled={fulfillmentSaving}
            onClick={() => setView("queue")}
          >
            <ClipboardList size={17} />
            Radni pregled
          </button>
          <button type="button" aria-pressed={view === "purchase"} disabled={fulfillmentSaving}
            onClick={() => setView("purchase")}>
            <Copy size={17} /> Za poručivanje
          </button>
          <button type="button" aria-pressed={view === "receipts"} disabled={fulfillmentSaving}
            onClick={() => { setReceiptFocusId(null); setView("receipts"); }}>
            <Package size={17} /> Prijem robe
          </button>
          <button
            type="button"
            aria-pressed={view === "suppliers"}
            disabled={fulfillmentSaving}
            onClick={() => setView("suppliers")}
          >
            <Settings2 size={17} />
            Dobavljači
          </button>
        </div>
        <button
          type="button"
          className="proc-icon-button"
          disabled={busy || fulfillmentSaving}
          onClick={() => {
            if (view === "purchase" || view === "receipts") setFulfillmentRefresh((value) => value + 1);
            else void load();
          }}
          aria-label="Osveži pregled nabavke"
        >
          <RefreshCw size={18} className={busy ? "account-spin" : ""} />
        </button>
      </div>
      {error && (
        <div className="proc-banner is-error" role="alert">
          <TriangleAlert size={20} />
          <div>
            <strong>Potrebna je provera</strong>
            <p>{error}</p>
            <button type="button" onClick={() => void load()} disabled={busy}>
              Osveži podatke
            </button>
          </div>
        </div>
      )}
      {message && (
        <div className={`proc-banner ${messageWarning ? "is-warning" : "is-success"}`} role="status">
          {messageWarning ? <TriangleAlert size={20} /> : <CheckCircle2 size={20} />}
          <p>{message}</p>
        </div>
      )}
      {view === "purchase" || view === "receipts" ? (
        <ProcurementFulfillment api={api} view={view} refreshVersion={fulfillmentRefresh}
          focusGroupId={receiptFocusId} onFocusHandled={clearReceiptFocus}
          onChanged={fulfillmentChanged} onBusyChange={setFulfillmentSaving} />
      ) : (busy && !data) || (view === "suppliers" && (busy || !supplierStatsReady) && !error) ? (
        <div className="proc-empty" role="status">
          <LoaderCircle size={28} className="account-spin" />
          <h3>Pripremamo pregled nabavke…</h3>
        </div>
      ) : data && view === "queue" ? (
        <>
          <div
            className="proc-order-mode"
            role="group"
            aria-label="Vrsta porudžbina"
          >
            <button
              type="button"
              aria-pressed={orderMode === "real"}
              onClick={() => {
                setOrderMode("real");
                setMobileDetail(false);
              }}
            >
              Stvarne <span>{realCount}</span>
            </button>
            <button
              type="button"
              aria-pressed={orderMode === "demo"}
              onClick={() => {
                setOrderMode("demo");
                setMobileDetail(false);
              }}
            >
              Demo / test <span>{demoCount}</span>
            </button>
            <span className="proc-mode-note">Broj zadataka po dobavljaču</span>
          </div>
          <div className="proc-metrics">
            {metrics.map((metric) => (
              <div
                key={metric.kind}
                className={`proc-metric is-${metric.kind}`}
              >
                <div>
                  <span>{metric.label}</span>
                  <metric.icon size={18} />
                </div>
                <strong>{metric.value.toLocaleString("sr-Latn-RS")}</strong>
                <small>
                  {orderMode === "demo" ? "test zadataka" : "nabavki"}
                </small>
              </div>
            ))}
          </div>
          <div className="proc-filters">
            <label className="proc-search">
              <Search size={18} />
              <input
                type="search"
                placeholder="Porudžbina, artikal ili šifra…"
                aria-label="Pretraži nabavke"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setMobileDetail(false);
                }}
              />
            </label>
            <label>
              <span className="proc-sr-only">Dobavljač</span>
              <select
                value={supplier}
                onChange={(event) => {
                  setSupplier(event.target.value);
                  setMobileDetail(false);
                }}
              >
                <option value="all">Svi dobavljači</option>
                {data.suppliers.map((source) => (
                  <option key={source.supplier} value={source.supplier}>
                    {source.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="proc-sr-only">Status nabavke</span>
              <select
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  setMobileDetail(false);
                }}
              >
                <option value="active">Aktivne nabavke</option>
                <option value="all">Svi statusi</option>
                {Object.entries(statuses).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {(data.hasMore || offset > 0) && (
            <div className="proc-banner">
              <Info size={18} />
              <p>
                Aktivne nabavke su prve u redu. Brojevi, pretraga i filteri
                odnose se na ovu stranu; dugmad za ostale strane su ispod liste.
              </p>
            </div>
          )}
          {!filtered.length ? (
            <div className="proc-empty">
              <span className="proc-empty-icon">
                <CheckCircle2 size={30} />
              </span>
              <h3>
                {search || filter !== "active" || supplier !== "all"
                  ? "Nema rezultata za ovaj izbor"
                  : orderMode === "real"
                    ? "Trenutno nema aktivne nabavke"
                    : "Nema aktivnih test zadataka"}
              </h3>
              <p>
                {orderMode === "real" && !realCount
                  ? "Kada stigne stvarna porudžbina, ovde će se pojaviti zasebna lista za svakog dobavljača."
                  : "Promenite filter ili pretragu da biste prikazali ostale porudžbine."}
              </p>
              {orderMode === "real" && demoCount > 0 && (
                <button
                  className="button"
                  type="button"
                  onClick={() => setOrderMode("demo")}
                >
                  Pogledaj test porudžbine <ArrowRight size={16} />
                </button>
              )}
            </div>
          ) : (
            <div
              className={`proc-workspace ${mobileDetail ? "is-detail-open" : ""}`}
            >
              <div className="proc-queue">
                <div className="proc-queue-heading">
                  <h3>Lista nabavke</h3>
                  <span>{filtered.length} zadataka</span>
                  <PrintButton
                    className="button button-light proc-print-list"
                    label="Štampaj spisak za slanje"
                    onClick={() => printOrders(uniqueOrders(filtered, data.orders), "list")}
                  />
                </div>
                <div className="proc-queue-columns" aria-hidden="true">
                  <span>Porudžbina / dobavljač</span>
                  <span>Status</span>
                </div>
                <div className="proc-queue-list">
                  {filtered.map((group) => (
                    <div
                      className={`proc-queue-item ${selected?.id === group.id ? "is-selected" : ""}`}
                      key={group.id}
                    >
                      <button
                        className="proc-queue-open"
                        type="button"
                        aria-pressed={selected?.id === group.id}
                        onClick={() => selectGroup(group.id)}
                      >
                        <div className="proc-queue-main">
                          <span
                            className={`proc-supplier-mark is-${group.supplier.toLowerCase()}`}
                          >
                            {supplierMark(group.supplier, group.supplier_label)}
                          </span>
                          <div>
                            <strong>{group.order.reference}</strong>
                            <span>
                              {group.supplier_label} · {quantity(group)} kom.
                            </span>
                          </div>
                        </div>
                        <Status status={group.status} reviewed={group.stage === "reviewed"} />
                        <div className="proc-queue-foot">
                          <span>{dateTime(group.created_at)}</span>
                          {group.warnings.length > 0 ? (
                            <span className="proc-queue-warning">
                              <TriangleAlert size={13} /> Proveriti
                            </span>
                          ) : (
                            <span>{group.items.length} stavki</span>
                          )}
                          {group.demo && <b>TEST</b>}
                          <ChevronRight size={14} />
                        </div>
                      </button>
                      {/* Feedback 10.12.2026: status se menja jednim klikom, odmah pored porudžbine. */}
                      <StageButtons
                        group={group}
                        busy={saving !== null}
                        onStage={(target, stage) => void setStage(target, stage)}
                      />
                    </div>
                  ))}
                </div>
              </div>
              {selected && (
                <section
                  className="proc-detail"
                  ref={detailRef}
                  tabIndex={-1}
                  aria-label={`Nabavka ${selected.order.reference} kod ${selected.supplier_label}`}
                >
                  <button
                    type="button"
                    className="proc-mobile-back"
                    onClick={() => setMobileDetail(false)}
                  >
                    <ArrowLeft size={18} /> Sve nabavke
                  </button>
                  <GroupDetail
                    key={`${selected.id}-${selected.version}`}
                    group={selected}
                    shipping={printableOrder(selected, data.orders)}
                    onPrint={() => printOrders([printableOrder(selected, data.orders)])}
                    saving={saving === selected.id}
                    busy={saving !== null}
                    onStage={(target, stage) => void setStage(target, stage)}
                    onSubmit={(event) => void updateGroup(selected, event)}
                    onResolve={() => void resolveIssue(selected)}
                    onMessage={value => { setMessage(value); setMessageWarning(false); }}
                  />
                </section>
              )}
            </div>
          )}
          {(data.hasMore || offset > 0) && (
            <div className="proc-pagination">
              <button
                className="button"
                type="button"
                disabled={busy || offset === 0}
                onClick={() => {
                  setOffset(Math.max(0, offset - 200));
                  setMobileDetail(false);
                }}
              >
                <ArrowLeft size={16} /> Prethodna
              </button>
              <span>
                Strana {Math.floor(offset / 200) + 1}
                <small>Brojevi i filteri važe za ovu stranu.</small>
              </span>
              <button
                className="button"
                type="button"
                disabled={busy || !data.hasMore}
                onClick={() => {
                  setOffset(offset + 200);
                  setMobileDetail(false);
                }}
              >
                Sledeća <ArrowRight size={16} />
              </button>
            </div>
          )}
        </>
      ) : (
        data && supplierStatsReady && !busy && !error && (
          <div className="proc-suppliers">
            <div className="proc-suppliers-heading">
              <div>
                <h3>Više izvora. Jedna prodavnica.</h3>
                <p>
                  Povezivanje, svežina kataloga i pravila dostupnosti za svakog
                  dobavljača.
                </p>
              </div>
              <button
                className="button"
                type="button"
                disabled={syncing || !!saving}
                onClick={() => void syncCatalog()}
              >
                <RefreshCw
                  size={16}
                  className={syncing ? "account-spin" : ""}
                />
                {syncing ? "Osvežavanje…" : "Osveži kataloge"}
              </button>
            </div>
            <div className="proc-supplier-grid">
              {suppliersWithStats.map((source) => (
                <SupplierCard
                  api={api}
                  key={`${source.supplier}-${source.price_field}-${source.catalog_enabled}-${source.price_currency}-${source.price_includes_vat}-${source.stock_max_age_hours}-${source.safety_stock}-${source.lead_time_days}-${source.priority}`}
                  source={source}
                  saving={saving === source.supplier}
                  onSubmit={(event) => void updateSupplier(source, event)}
                    onSourceSaved={(syncRequired) => {
                      setMessageWarning(syncRequired);
                      setMessage(syncRequired
                        ? `Izvor za ${source.label} je sačuvan. Osvežite kataloge, pa ponovo uključite objavu u podešavanjima dobavljača.`
                        : `Podešavanja izvora za ${source.label} su sačuvana.`);
                      void load();
                    }}
                />
              ))}
            </div>
            <div className="proc-banner">
              <ShieldCheck size={20} />
              <div>
                <strong>Pristupni podaci ostaju zaštićeni</strong>
                <p>
                  API ključevi se podešavaju na serveru i ne prikazuju se u
                  admin centru. Preuzimanje kataloga ne šalje porudžbine
                  dobavljačima.
                </p>
              </div>
            </div>
          </div>
        )
      )}
      {printView}
    </div>
  );
}

function GroupDetail({
  group,
  shipping,
  onPrint,
  saving,
  busy,
  onStage,
  onSubmit,
  onResolve,
  onMessage,
}: {
  group: ProcurementGroup;
  shipping: PrintOrder;
  onPrint: () => void;
  saving: boolean;
  busy: boolean;
  onStage: (group: ProcurementGroup, stage: ProcurementStage) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onResolve: () => void;
  onMessage: (message: string) => void;
}) {
  const [manualCopy, setManualCopy] = useState(false);
  const costs = costTotals(group);
  const closed = ["completed", "cancelled"].includes(group.order.status);
  const canIssue = group.allowedTransitions.includes("issue");
  const canCancel = group.allowedTransitions.includes("cancelled");
  const history = [
    group.reviewed_at ? `Pregledano ${dateTime(group.reviewed_at)}` : "",
    group.ordered_at ? `Poručeno ${dateTime(group.ordered_at)}` : "",
    group.received_at ? `Primljeno ${dateTime(group.received_at)}` : "",
  ].filter(Boolean);
  async function copyList() {
    try {
      await navigator.clipboard.writeText(handoffText(group));
      onMessage(
        group.demo
          ? "Kopirana je lista TEST porudžbine. Ne šaljite je dobavljaču."
          : "Lista je kopirana. Pošaljite je dobavljaču kroz dogovoreni kanal, pa kliknite Poručeno.",
      );
    } catch {
      setManualCopy(true);
    }
  }
  return (
    <>
      <div className="proc-detail-heading">
        <span className="proc-eyebrow">
          {group.demo ? "TEST NABAVKA" : "NABAVKA PO DOBAVLJAČU"}
        </span>
        <div>
          <h3>{group.order.reference}</h3>
          <Status status={group.status} reviewed={group.stage === "reviewed"} />
        </div>
        <p>
          {group.supplier_label}
          <span>·</span>
          {dateTime(group.created_at)}
          {group.order.customer?.fullName && (
            <>
              <span>·</span>
              {group.order.customer.fullName}
            </>
          )}
        </p>
      </div>
      {/* Feedback 10.12.2026: umesto skale napretka, „Sledećeg koraka“ i forme sa
          obaveznom referencom, četiri koraka se menjaju jednim klikom. */}
      {!closed && (
        <div className="proc-stage-detail">
          <StageButtons group={group} busy={busy} onStage={onStage} size="detail" />
          {group.status === "issue" && !group.demo && (
            <button className="button button-light" type="button" disabled={busy} onClick={onResolve}>
              <Check size={17} aria-hidden="true" /> Problem rešen
            </button>
          )}
          {saving && (
            <span className="proc-stage-saving" role="status">
              <LoaderCircle size={15} className="account-spin" /> Čuvanje…
            </span>
          )}
          {history.length > 0 && <small>{history.join(" · ")}</small>}
        </div>
      )}
      {/* Feedback 11.12.2026: kome i gde ide paket i koliko se naplaćuje, bez odlaska u Porudžbine. */}
      <ShippingDetails order={shipping} title="Kupac i adresa za slanje" />
      <div className="proc-customer-order">
        <div className="proc-customer-actions">
          {/* A full navigation restores the target admin tab from the URL. */}
          <a
            className="button button-light"
            href={`/admin?sekcija=porudzbine&porudzbina=${encodeURIComponent(group.order.reference)}`}
          >
            <Package size={16} aria-hidden="true" />
            Otvori porudžbinu
            <ArrowRight size={16} aria-hidden="true" />
          </a>
          <PrintButton onClick={onPrint} />
        </div>
        <p>
          Porudžbinu kupca otkažite u Porudžbinama. Ovde menjate samo nabavku kod dobavljača.
          Otkazane nabavke ostaju u evidenciji pod „Svi statusi“.
        </p>
      </div>
      {group.demo && (
        <div className="proc-demo-strip">
          <ShieldCheck size={17} /> Test podaci — ovu listu ne šaljite
          dobavljaču.
        </div>
      )}
      {group.warnings.length > 0 && (
        <div className="proc-warnings">
          <strong>
            <TriangleAlert size={16} /> Proverite pre nastavka
          </strong>
          <ul>
            {group.warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="proc-items-head">
        <h4>Artikli za {group.supplier_label}</h4>
        <span>{quantity(group)} kom.</span>
      </div>
      <div className="proc-item-table">
        <table>
          <thead>
            <tr>
              <th scope="col">Artikal / šifra dobavljača</th>
              <th scope="col">Kom.</th>
              <th scope="col">Primljeno</th>
              <th scope="col">Nabavna / kom.</th>
              <th scope="col">Kupac plaća / kom.</th>
            </tr>
          </thead>
          <tbody>
            {group.items.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                  <code>{item.supplier_sku || "Šifra nije potvrđena"}</code>
                  {item.stock_confirmation_required && <small>Proverite dostupnost pre slanja</small>}
                </td>
                <td>{item.quantity}</td>
                <td className="proc-received-cell">
                  <strong>{item.received_quantity}</strong>
                </td>
                <td>
                  {money(item.supplier_unit_cost, item.supplier_cost_currency)}
                  <small>
                    {item.supplier_price_includes_vat === null
                      ? "PDV nije potvrđen"
                      : item.supplier_price_includes_vat
                        ? "sa PDV-om"
                        : "bez PDV-a"}
                  </small>
                </td>
                <td>
                  {money(item.unit_price, "RSD")}
                  <small>sa PDV-om</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="proc-item-cards">
        {group.items.map((item) => (
          <div className="proc-item-card" key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <code>{item.supplier_sku || "Šifra nije potvrđena"}</code>
              {item.stock_confirmation_required && <small>Proverite dostupnost pre slanja</small>}
            </div>
            <span>{item.quantity} kom.</span>
            <p className="proc-received-line">
              <span>Primljeno od {item.quantity} kom.</span>
              <b>{item.received_quantity}</b>
            </p>
            <p>
              Nabavna / kom.{" "}
              <b>
                {money(item.supplier_unit_cost, item.supplier_cost_currency)}
              </b>
              <small>
                {item.supplier_price_includes_vat === null
                  ? "PDV nije potvrđen"
                  : item.supplier_price_includes_vat
                    ? "sa PDV-om"
                    : "bez PDV-a"}
              </small>
            </p>
            <p>
              Kupac plaća / kom. <b>{money(item.unit_price, "RSD")}</b>
            </p>
          </div>
        ))}
      </div>
      <div className="proc-cost-total">
        <span>Snimak nabavne vrednosti</span>
        <strong>
          {Object.entries(costs.totals)
            .map(([currency, total]) => money(total, currency))
            .join(" + ") || "Nije potvrđeno"}
        </strong>
      </div>
      <p className="proc-help">
        {costs.missing > 0
          ? `${costs.missing} stavki nema potvrđenu nabavnu cenu. `
          : ""}
        Cene su sačuvane uz porudžbinu. Konačnu cenu, PDV i trošak dostave
        potvrdite sa dobavljačem.
      </p>
      <div className="proc-handoff-actions">
        <button
          className="button button-dark"
          type="button"
          onClick={() => void copyList()}
        >
          <Copy size={16} />
          Kopiraj {group.demo ? "test " : ""}listu
        </button>
        <button
          className="button"
          type="button"
          onClick={() => exportGroup(group)}
        >
          <Download size={16} />
          Preuzmi CSV
        </button>
      </div>
      {manualCopy && (
        <label className="proc-copy-fallback">
          Kopirajte listu ručno
          <textarea
            readOnly
            rows={6}
            value={handoffText(group)}
            onFocus={(event) => event.currentTarget.select()}
            autoFocus
          />
        </label>
      )}
      <p className="proc-handoff-note">
        <Info size={14} /> Kopiranje i preuzimanje ne šalju porudžbinu
        dobavljaču.
      </p>
      {(group.supplier_reference || group.note) && (
        <div className="proc-saved-note">
          {group.supplier_reference && <p>Referenca dobavljača: {group.supplier_reference}</p>}
          {group.note && <p>Beleška: {group.note}</p>}
        </div>
      )}
      {closed ? (
        <div className="proc-closed-note">
          <strong>Porudžbina je zatvorena</strong>
          <p>Sačuvani podaci služe za pregled istorije.</p>
        </div>
      ) : (
        (canIssue || canCancel) && (
          <details className="proc-problem" open={group.status === "issue" ? true : undefined}>
            <summary>
              <TriangleAlert size={16} aria-hidden="true" />
              Problem ili otkazivanje
            </summary>
            <form onSubmit={onSubmit}>
              <label>
                Šta treba rešiti?
                <textarea
                  name="note"
                  defaultValue={group.note ?? ""}
                  maxLength={2000}
                  rows={3}
                  required
                  minLength={3}
                  placeholder="Npr. dobavljač nema artikal, stigla je pogrešna boja…"
                />
              </label>
              <div className="proc-problem-actions">
                {canIssue && (
                  <button className="button" type="submit" name="status" value="issue" disabled={busy}>
                    <TriangleAlert size={16} aria-hidden="true" />
                    Označi problem
                  </button>
                )}
                {canCancel && (
                  <button className="button proc-cancel-button" type="submit" name="status" value="cancelled" disabled={busy}>
                    Otkaži nabavku
                  </button>
                )}
              </div>
            </form>
          </details>
        )
      )}
    </>
  );
}

function SupplierCard({
  source,
  saving,
  onSubmit,
  api,
  onSourceSaved,
}: {
  source: CountedSupplier;
  saving: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  api: Api;
  onSourceSaved: (syncRequired: boolean) => void;
}) {
  return (
    <article className="proc-supplier-card">
      <div className="proc-supplier-card-head">
        <span
          className={`proc-supplier-mark is-${source.supplier.toLowerCase()}`}
        >
          {supplierMark(source.supplier, source.label)}
        </span>
        <div>
          <h4>{source.label}</h4>
          <span className={`proc-source-status is-${source.status}`}>
            {supplierStatuses[source.status]}
          </span>
        </div>
        <Truck size={21} />
      </div>
      <div className="proc-supplier-numbers">
        <div>
          <strong>{source.productCount.toLocaleString("sr-Latn-RS")}</strong>
          <span>u katalogu</span>
        </div>
        <div>
          <strong>{source.availableCount.toLocaleString("sr-Latn-RS")}</strong>
          <span>dostupnih artikala</span>
        </div>
      </div>
      <dl className="proc-source-meta">
        <div>
          <dt>API / cenovnik</dt>
          <dd>
            {source.configured ? "Pristup podešen" : "Čeka pristupne podatke"}
          </dd>
        </div>
        <div>
          <dt>Poslednje osvežavanje</dt>
          <dd>
            {dateTime(
              source.lastSync?.finished_at || source.lastSync?.started_at,
            )}
          </dd>
        </div>
        <div>
          <dt>Poručivanje</dt>
          <dd>Lista → dogovoreni kanal</dd>
        </div>
        <div>
          <dt>Prodajni katalog</dt>
          <dd>
            {source.catalog_enabled
              ? "Uključen uz proveru podataka"
              : "Čeka aktivaciju"}
          </dd>
        </div>
      </dl>
      {source.warnings.length > 0 && (
        <div className="proc-warnings">
          <ul>
            {source.warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <SupplierCatalog source={source} api={api} />
      <SupplierSourceEditor supplier={source.supplier} api={api} onSaved={onSourceSaved} />
      <details className="proc-supplier-settings">
        <summary>
          <Settings2 size={16} /> Podešavanja dobavljača{" "}
          <ChevronRight size={16} />
        </summary>
        <form onSubmit={onSubmit}>
          <p className="proc-help">
            Cenu, valutu i poreski tretman potvrdite sa dobavljačem. Promena
            cenovne osnove isključuje objavu do novog osvežavanja kataloga.
          </p>
          {source.supplier === "dv" && (
            <p className="proc-help" id="dv-xml-price-basis">
              Uvoz koristi polje <code>vpCena</code> iz XML fajla. PDV podešavanje
              menjajte tek kada Digital Vision potvrdi da li to polje sadrži cenu
              sa PDV-om ili bez njega. „Moja cena“ na portalu može biti drugačija.
            </p>
          )}
          <div className="proc-form-grid">
            {source.supplier === "trig" && (
              <label className="proc-field-full">
                Koja API cena važi za prodavnicu?
                <select
                  name="priceField"
                  defaultValue={source.price_field ?? ""}
                >
                  <option value="">Nije potvrđena</option>
                  <option value="Price">Price</option>
                  <option value="ClientPrice">ClientPrice</option>
                </select>
              </label>
            )}
            <label>
              Valuta nabavne cene
              <select
                name="priceCurrency"
                defaultValue={source.price_currency ?? ""}
              >
                <option value="">Nije potvrđena</option>
                <option value="RSD">RSD — dinar</option>
                <option value="EUR">EUR — evro</option>
                <option value="USD">USD — dolar</option>
              </select>
            </label>
            <label>
              PDV u nabavnoj ceni
              <select
                name="priceIncludesVat"
                aria-describedby={source.supplier === "dv" ? "dv-xml-price-basis" : undefined}
                defaultValue={
                  source.price_includes_vat === null
                    ? ""
                    : String(source.price_includes_vat)
                }
              >
                <option value="">Nije potvrđeno</option>
                <option value="false">Cena bez PDV-a</option>
                <option value="true">Cena sa PDV-om</option>
              </select>
            </label>
            <label>
              Svežina zaliha (sati)
              <input
                name="stockMaxAgeHours"
                type="number"
                min={1}
                max={168}
                step={1}
                required
                defaultValue={source.stock_max_age_hours}
              />
            </label>
            <label>
              Rezerva zaliha (kom.)
              <input
                name="safetyStock"
                type="number"
                min={0}
                max={100000}
                step={1}
                required
                defaultValue={source.safety_stock}
              />
            </label>
            <label>
              Dogovoreni rok (dana)
              <input
                name="leadTimeDays"
                type="number"
                min={0}
                max={90}
                step={1}
                defaultValue={source.lead_time_days ?? ""}
                placeholder="Nije potvrđen"
              />
            </label>
            <label>
              Prioritet izvora
              <input
                name="priority"
                type="number"
                min={0}
                max={1000}
                step={1}
                required
                defaultValue={source.priority}
              />
            </label>
          </div>
          <p className="proc-help">
            Rezerva se primenjuje na poznate količine. Dostupnost bez tačne
            količine traži proveru kod dobavljača. Dogovoreni rok dobavljača
            nije obećani rok isporuke kupcu.
          </p>
          <label className="proc-check">
            <input
              type="checkbox"
              name="catalogEnabled"
              defaultChecked={source.catalog_enabled}
            />
            <span>
              Uključi ovog dobavljača u prodajni katalog kada podaci prođu
              proveru.
            </span>
          </label>
          <button
            className="button button-dark"
            type="submit"
            disabled={saving}
          >
            {saving ? (
              <LoaderCircle size={16} className="account-spin" />
            ) : (
              <Check size={16} />
            )}
            Sačuvaj podešavanja
          </button>
        </form>
      </details>
    </article>
  );
}

function SupplierCatalog({
  source,
  api,
}: {
  source: SupplierOverview;
  api: Api;
}) {
  const isDigitalVision = source.supplier === "dv";
  const [catalog, setCatalog] = useState<CatalogPreview | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function searchCatalog() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ catalog: CatalogPreview }>(
        `/api/admin/procurement?supplier=${encodeURIComponent(source.supplier)}&catalogQuery=${encodeURIComponent(query.trim())}&supplierStats=0`,
      );
      if (active.current) setCatalog(result.catalog);
    } catch (err) {
      if (active.current)
        setError(
          err instanceof Error
            ? err.message
            : "Pregled kataloga nije dostupan.",
        );
    } finally {
      if (active.current) setBusy(false);
    }
  }
  function rawPrice(value: number | null) {
    return value === null
      ? "—"
      : prikazIznosa(Number(value));
  }
  const pdvOpis = source.price_includes_vat === null
    ? "PDV nije potvrđen."
    : isDigitalVision
      ? `Podešeno je da se XML cena koristi kao iznos ${source.price_includes_vat ? "sa PDV-om" : "bez PDV-a"}.`
      : source.price_includes_vat ? "Cena uključuje PDV." : "Cena je bez PDV-a.";
  return (
    <details
      className="proc-supplier-settings proc-catalog-preview"
      onToggle={(event) => {
        if (event.currentTarget.open && !catalog && !busy) void searchCatalog();
      }}
    >
      <summary>
        <Search size={16} /> Pregled uvezenih artikala{" "}
        <ChevronRight size={16} />
      </summary>
      <p className="proc-help">
        {isDigitalVision ? (
          <>Cena u ovom pregledu je preuzeta iz polja <code>vpCena</code> u XML fajlu.
          Može se razlikovati od „Moje cene“ koju vidite na portalu Digital Visiona.</>
        ) : (
          <>Ovo su podaci dobavljača. Pregled je dostupan i kada artikli još nisu
          odobreni za prodavnicu.</>
        )}
      </p>
      <form
        className="proc-catalog-search"
        onSubmit={(event) => {
          event.preventDefault();
          void searchCatalog();
        }}
      >
        <label className="proc-search">
          <span className="proc-sr-only">Naziv artikla kod dobavljača</span>
          <Search size={17} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            maxLength={100}
            placeholder="Naziv artikla…"
          />
        </label>
        <button
          type="submit"
          className="proc-icon-button"
          disabled={busy}
          aria-label="Pretraži katalog dobavljača"
        >
          {busy ? (
            <LoaderCircle size={18} className="account-spin" />
          ) : (
            <ArrowRight size={18} />
          )}
        </button>
      </form>
      {error && (
        <p className="proc-catalog-error" role="alert">
          {error}
        </p>
      )}
      {!source.price_currency && (
        <p className="proc-help">
          Valuta prikazanih cena nije potvrđena. Vrednosti se ne koriste za
          prodaju dok se cenovna osnova ne potvrdi.
        </p>
      )}
      {source.price_currency && (
        <p className="proc-help">
          Potvrđena valuta: {source.price_currency}.{" "}
          {pdvOpis}
        </p>
      )}
      <div className="proc-catalog-results" aria-busy={busy}>
        {catalog?.items.map((item) => (
          <div key={item.supplier_sku} className="proc-catalog-item">
            <strong>{item.name}</strong>
            <code>{item.supplier_sku}</code>
            <div>
              <span>
                {source.supplier === "trig" ? "Price" : isDigitalVision ? "vpCena iz XML-a" : "Nabavna cena"}
                <b>
                  {rawPrice(item.price)}
                  {source.price_currency ? ` ${source.price_currency}` : ""}
                </b>
              </span>
              {source.supplier === "trig" && (
                <span>
                  ClientPrice
                  <b>
                    {rawPrice(item.client_price)}
                    {source.price_currency ? ` ${source.price_currency}` : ""}
                  </b>
                </span>
              )}
            </div>
            <small
              className={
                item.available && item.stock_status === "available"
                  ? "is-available"
                  : ""
              }
            >
              {!item.available || item.stock_status === "unavailable"
                ? "Nije dostupno"
                : item.stock_status !== "available"
                  ? "Lager treba proveriti"
                  : item.stock !== null
                    ? `Raspoloživo ${item.stock} kom.`
                    : "Dostupnost bez tačne količine"}
            </small>
          </div>
        ))}
      </div>
      {catalog && !catalog.items.length && (
        <p className="proc-help">Nema artikala za ovu pretragu.</p>
      )}
      {catalog?.hasMore && (
        <p className="proc-help">
          Prikazano je prvih 50 rezultata. Unesite precizniji naziv za uži
          izbor.
        </p>
      )}
    </details>
  );
}
