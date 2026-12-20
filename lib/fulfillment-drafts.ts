// Working copies made solely from saved admin data. They are never a WS payload
// or evidence that a document exists in Calculus.
type GoodsLine = {
  name: string;
  supplier_sku?: string | null;
  quantity: number;
};

type ReceiptSource = {
  supplier_label: string;
  supplier_invoice_number: string;
  supplier_invoice_date: string | null;
  supplier_order_reference: string;
  received_on: string;
  calculus_state: string;
  calculus_document_id?: string | null;
  calculus_document_number?: string | null;
  calculus_receipt_id?: string | null;
  calculus_receipt_number?: string | null;
  items: (GoodsLine & {
    order_reference: string;
    unit_cost_net: number | null;
    sale_price_gross: number;
  })[];
};

type PackingGoods = GoodsLine & { product_id: string; unit_price: number; line_total: number };
export type OtpObservation = {
  otp_seen_fa_id?: string | null;
  otp_seen_id?: string | null;
  otp_seen_number?: string | null;
  otp_checked_at?: string | null;
  otp_check_status?: "linked" | "absent" | "review" | null;
};
export type PackingSource = {
  reference: string;
  demo: boolean;
  status: string;
  currency: string;
  total: number;
  discount_percent?: number | null;
  delivery_fee_snapshot?: number | null;
  payable_total?: number | null;
  payment_method?: string | null;
  payment_status?: string | null;
  order_items?: PackingGoods[];
  calculus_export?: {
    state?: string;
    document_id?: string | null;
    document_number?: string | null;
    inspection?: {
      exists: boolean;
      referenceMatches?: boolean;
      linkedCount: number | null;
      fiscalNumber: string | null;
    } | null;
  } | null;
  fulfillment?: OtpObservation & {
    stage: string;
    packed_at?: string | null;
    fiscal_number?: string | null;
    fiscal_document_id?: string | null;
    otp_state: string;
    otp_document_number?: string | null;
    otp_document_id?: string | null;
  } | null;
};

const decimal = new Intl.NumberFormat("sr-Latn-RS", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const packingDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" });
const money = (cents: number) => decimal.format(cents / 100) + " RSD";
const clean = (text?: string | null) => text?.replace(/[\s\p{Cc}]+/gu, " ").trim() ?? "";

function cents(value?: number | null) {
  if (typeof value !== "number" || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) return null;
  return Math.round(value * 100);
}

function validDay(date: string | null): date is string {
  return !!date && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}

function lineProblem(item: GoodsLine) {
  const sku = item.supplier_sku;
  if (!sku || clean(sku) !== sku || sku.length > 120 || /['%*?\\]/.test(sku)) return "Proverite šifru dobavljača.";
  if (!clean(item.name)) return "Proverite naziv artikla.";
  if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) return "Proverite primljenu količinu.";
  return null;
}

function prepareLines<T extends GoodsLine>(items: T[], describe: (item: T) =>
  { issue: string } | { unit: number; identity: string; detail: string }) {
  if (!items.length) return { issue: "Nema sačuvanih stavki." };
  const seen = new Map<string, string>();
  const rows: string[] = [];
  let total = 0;
  for (const [index, item] of items.entries()) {
    const at = "Stavka " + (index + 1) + " · ";
    const problem = lineProblem(item);
    if (problem) return { issue: at + problem };
    const detail = describe(item);
    if ("issue" in detail) return { issue: at + detail.issue };
    const sku = item.supplier_sku!;
    if (seen.has(sku) && seen.get(sku) !== detail.identity)
      return { issue: "Proverite različite artikle ili cene pod šifrom " + sku + "." };
    seen.set(sku, detail.identity);
    const amount = item.quantity * detail.unit;
    total += amount;
    if (!Number.isSafeInteger(total)) return { issue: "Proverite zbir stavki." };
    rows.push((index + 1) + ". " + sku + " · " + clean(item.name) + " · " +
      item.quantity + " × " + money(detail.unit) + " = " + money(amount) + detail.detail);
  }
  return { rows, total, issue: null };
}

function localCopy(kind: "UKM" | "OTP", header: string[], rows: string[], total: string) {
  return [
    "Lokalni nacrt " + kind + " · MOBITOK",
    "Samo za proveru. Pre unosa proverite šifre dobavljača i postojeće dokumente u Calculusu.",
    ...header, ...rows, total,
  ].join("\n");
}

export function localUkmDraft(receipt: ReceiptSource) {
  if (receipt.calculus_state !== "not_sent" || receipt.calculus_document_id || receipt.calculus_document_number ||
      receipt.calculus_receipt_id || receipt.calculus_receipt_number) return null;

  const lines = prepareLines(receipt.items, item => {
    const net = cents(item.unit_cost_net);
    const gross = cents(item.sale_price_gross);
    if (net === null) return { issue: "Dopunite nabavnu cenu bez PDV-a." };
    if (gross === null) return { issue: "Proverite prodajnu cenu sa PDV-om." };
    return { unit: net, identity: JSON.stringify([clean(item.name), net, gross]),
      detail: " · MP/kom. " + money(gross) + " · " + clean(item.order_reference) };
  });
  const missing = [
    !clean(receipt.supplier_invoice_number) && "broj fakture",
    !validDay(receipt.supplier_invoice_date) && "datum fakture",
  ].filter(Boolean);
  const issue = [
    !clean(receipt.supplier_label) && "Proverite dobavljača.",
    !validDay(receipt.received_on) && "Proverite datum prijema.",
    missing.length > 0 && "Dopunite " + missing.join(" i ") + ".",
    lines.issue,
  ].filter(Boolean).join(" ");
  const total = lines.total == null ? "" : "Nabavna bez PDV-a · " + money(lines.total);
  const clipboard = issue ? "" : localCopy("UKM", [
    "Dobavljač · " + clean(receipt.supplier_label),
    "Faktura · " + clean(receipt.supplier_invoice_number) + " · " + receipt.supplier_invoice_date,
    "Prijem · " + receipt.received_on,
    ...(clean(receipt.supplier_order_reference) ? ["Porudžbenica · " + clean(receipt.supplier_order_reference)] : []),
    "Šifra dobavljača · artikal · kom. × nabavna bez PDV-a · MP sa PDV-om · porudžbina",
  ], lines.rows!, total);
  return { total, issue, clipboard };
}

export function otpObservation(order: PackingSource) {
  const stage = order.fulfillment;
  if (!stage || stage.otp_state !== "not_sent") return null;
  const number = clean(stage.otp_seen_number || stage.otp_document_number);
  const id = stage.otp_seen_id || stage.otp_document_id;
  if (!id && !number && stage.otp_check_status !== "linked" && stage.otp_check_status !== "review") return null;
  const faId = order.calculus_export?.document_id;
  const same = !!faId && faId === stage.otp_seen_fa_id;
  const linked = same && stage.otp_check_status === "linked" && !!stage.otp_seen_id;
  return {
    linked,
    mismatch: Boolean(faId && stage.otp_seen_fa_id && !same),
    document: number || (id ? "ID " + id : ""),
  };
}

export function localOtpDraft(order: PackingSource) {
  const stage = order.fulfillment;
  if (order.demo !== false || !stage?.packed_at || stage.otp_state !== "not_sent" ||
      otpObservation(order) ||
      !["packed", "fiscalized", "label_created", "shipped", "delivered"].includes(stage.stage) ||
      !(["received", "reviewing"].includes(order.status) || order.status === "completed" && stage.stage === "delivered")) return null;

  const fa = order.calculus_export;
  const check = fa?.inspection;
  const reviewOnly = Boolean(stage.fiscal_number || check?.fiscalNumber || check?.linkedCount || stage.stage !== "packed");
  const incomplete = (issue: string) => ({ issue, reviewOnly, total: "", clipboard: "", rows: [] as string[] });
  if (!/^MT-[A-F\d]{10}$/.test(order.reference) || fa?.state !== "exported" ||
      !/^[1-9]\d{0,9}$/.test(fa.document_id ?? "") || !clean(fa.document_number) ||
      (check && (!check.exists || !check.referenceMatches)) ||
      (stage.fiscal_number && stage.fiscal_document_id !== fa.document_id))
    return incomplete("Proverite fakturu vezanu za ovu porudžbinu u Calculusu.");
  const packed = new Date(stage.packed_at);
  if (!Number.isFinite(packed.getTime())) return incomplete("Proverite datum pakovanja.");
  const paid = order.payment_status === "paid";
  if (!(order.payment_method === "cod" && (paid || order.payment_status === "unpaid") ||
        order.payment_method === "card" && (paid || order.payment_status === "authorized") ||
        order.payment_method === "ips_qr" && paid))
    return incomplete("Proverite način i status plaćanja.");
  if (order.discount_percent !== 0) return incomplete("Proverite popust i iznose na fakturi u Calculusu.");
  const goods = cents(order.total);
  const delivery = cents(order.delivery_fee_snapshot);
  const payable = cents(order.payable_total);
  if (order.currency !== "RSD" || goods === null || delivery === null || !payable || goods + delivery !== payable)
    return incomplete("Proverite valutu, cenu robe i iznos dostave.");
  const lines = prepareLines(order.order_items ?? [], item => {
    const unit = cents(item.unit_price);
    if (unit === null || item.quantity > 20 || cents(item.line_total) !== unit * item.quantity)
      return { issue: "Proverite količinu i iznos na fakturi." };
    return { unit, identity: JSON.stringify([item.product_id, unit]), detail: "" };
  });
  if (lines.issue || lines.total !== goods) return incomplete(lines.issue || "Zbir stavki se razlikuje od iznosa robe.");
  const total = "Roba bez dostave · " + money(goods);
  const clipboard = localCopy("OTP", [
    "Porudžbina · " + order.reference, "Faktura · " + clean(fa.document_number),
    "Spakovano · " + packingDay.format(packed),
    "Šifra dobavljača · artikal · kom. × MP sa PDV-om",
  ], lines.rows, total);
  return { issue: "", reviewOnly, total, clipboard, rows: lines.rows };
}
