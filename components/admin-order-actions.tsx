"use client";

import { useState, type FormEvent } from "react";
import "./admin-order-actions.css";

type Customer = { fullName?: string; email?: string; phone?: string; address?: string; city?: string; postalCode?: string; note?: string; billingCompany?: { name: string; pib: string } };
type Item = { product_id: string; name: string; quantity: number };
type AdminOrder = { id: string; status: string; updated_at?: string; can_edit?: boolean; can_cancel?: boolean; customer?: Customer; order_items?: Item[] };
type Api = <T,>(path: string, init?: RequestInit) => Promise<T>;

export default function AdminOrderActions({ order, api, onRefresh, busy, cancellationBlocked }: {
  order: AdminOrder; api: Api; onRefresh: () => Promise<void>; busy: boolean; cancellationBlocked: boolean;
}) {
  const [view, setView] = useState<"closed" | "edit" | "cancel">("closed");
  const [customer, setCustomer] = useState<Customer>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [editSnapshot, setEditSnapshot] = useState<{ updatedAt: string; items: Item[] } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const items = order.order_items || [];
  const canEdit = order.can_edit === true && Boolean(order.updated_at) && items.length > 0;
  const canCancel = order.can_cancel === true && !cancellationBlocked && order.status !== "cancelled";
  const disabled = busy || pending;

  function startEdit() {
    if (!order.updated_at) return;
    setEditSnapshot({ updatedAt: order.updated_at, items: items.map((item) => ({ ...item })) });
    setCustomer({ ...order.customer });
    setQuantities(Object.fromEntries(items.map((item) => [item.product_id, String(item.quantity)])));
    setError(""); setMessage(""); setView("edit");
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !canEdit || !editSnapshot) return;
    const values = editSnapshot.items.map((item) => ({ productId: item.product_id, quantity: Number(quantities[item.product_id]) }));
    if (values.some((item) => !Number.isInteger(item.quantity) || item.quantity < 0 || item.quantity > 20) || !values.some((item) => item.quantity > 0)) {
      setError("Unesite količinu od 0 do 20 i zadržite bar jedan artikal."); return;
    }
    setPending(true); setError(""); setMessage("");
    try {
      await api("/api/admin", { method: "PATCH", body: JSON.stringify({ action: "edit_order", orderId: order.id, expectedUpdatedAt: editSnapshot.updatedAt,
        customer: { fullName: customer.fullName || "", email: customer.email || "", phone: customer.phone || "", address: customer.address || "", city: customer.city || "", postalCode: customer.postalCode || "", note: customer.note || "", ...(customer.billingCompany ? { billingCompany: customer.billingCompany } : {}) },
        items: values }) });
      await onRefresh(); setView("closed"); setMessage("Porudžbina je izmenjena.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Izmena nije sačuvana."); }
    finally { setPending(false); }
  }
  async function cancelOrder() {
    if (disabled || !canCancel) return;
    setPending(true); setError(""); setMessage("");
    try {
      await api("/api/admin", { method: "PATCH", body: JSON.stringify({ action: "update_order", orderId: order.id, status: "cancelled" }) });
      await onRefresh(); setView("closed"); setMessage("Porudžbina je otkazana.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Porudžbina nije otkazana."); }
    finally { setPending(false); }
  }
  return <div className="admin-order-actions">
    <div className="admin-order-actions-buttons">
      <button type="button" className="button button-dark" disabled={disabled || !canEdit} onClick={startEdit}>Izmeni porudžbinu</button>
      <button type="button" className="button button-outline" disabled={disabled || !canCancel} onClick={() => { setError(""); setMessage(""); setView("cancel"); }}>Otkaži porudžbinu</button>
    </div>
    {!canEdit && <p className="admin-order-help">Izmena je dostupna pre nabavke i prenosa, za neplaćene porudžbine pouzećem.</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="admin-order-error">{error}</p>}
    {view === "cancel" && <div className="admin-order-confirm">
      <p>Da li zaista želite da otkažete ovu porudžbinu?</p>
      <div className="admin-order-actions-buttons"><button type="button" className="button button-dark" disabled={disabled} onClick={() => void cancelOrder()}>Potvrdi otkazivanje</button><button type="button" className="button button-outline" disabled={disabled} onClick={() => { setError(""); setView("closed"); }}>Nazad</button></div>
    </div>}
    {view === "edit" && <form className="admin-order-edit" onSubmit={(event) => void save(event)}>
      <p>Promenite podatke za dostavu i količine postojećih artikala. Nula uklanja artikal; cena se računa prema postojećim cenama porudžbine.</p>
      {([ ["fullName", "Ime i prezime", "text", 120], ["phone", "Telefon", "tel", 24], ["address", "Adresa", "text", 200], ["city", "Grad", "text", 100], ["postalCode", "Poštanski broj", "text", 12] ] as const).map(([key, label, type, max]) => <label key={key}>{label}<input className="field" type={type} value={customer[key] || ""} maxLength={max} required onChange={(event) => setCustomer({ ...customer, [key]: event.target.value })} /></label>)}
      <label>Email adresa<input className="field" type="email" value={customer.email || ""} readOnly /></label>
      <small>Email ostaje nepromenjen zbog povezanosti porudžbine sa nalogom.</small>
      <label>Napomena<textarea className="field" maxLength={1000} value={customer.note || ""} onChange={(event) => setCustomer({ ...customer, note: event.target.value })} /></label>
      <fieldset><legend>Količine artikala</legend>{editSnapshot?.items.map((item) => <label key={item.product_id}>{item.name}<input className="field" type="number" min="0" max="20" step="1" required value={quantities[item.product_id] ?? ""} onChange={(event) => setQuantities({ ...quantities, [item.product_id]: event.target.value })} /></label>)}</fieldset>
      <div className="admin-order-actions-buttons"><button className="button button-dark" disabled={disabled || !canEdit} type="submit">Sačuvaj izmene</button><button className="button button-outline" type="button" disabled={disabled} onClick={() => { setError(""); setView("closed"); }}>Odustani</button></div>
    </form>}
  </div>;
}
