"use client";

import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Mail, Phone, RefreshCw, TriangleAlert } from "lucide-react";
import "./admin-complaints.css";

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;
type Complaint = {
  id: string;
  reference: string;
  full_name: string;
  email: string;
  phone: string;
  order_reference: string;
  purchase_date: string;
  product: string;
  description: string;
  remedy: string | null;
  status: string;
  created_at: string;
};

const remedies: Record<string, string> = {
  repair: "Popravka",
  replacement: "Zamena",
  price_reduction: "Umanjenje cene",
  refund: "Povraćaj novca",
  unsure: "Nisam siguran/a",
};

function dateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("sr-Latn-RS", {
    day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Belgrade",
  }).format(date);
}
function purchaseDate(value: string) {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${Number(day)}. ${Number(month)}. ${year}.` : value;
}
// Zakonski rok za odgovor kupcu je 8 dana od prijema reklamacije.
function answerDue(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  date.setDate(date.getDate() + 8);
  return new Intl.DateTimeFormat("sr-Latn-RS", { day: "numeric", month: "numeric", year: "numeric", timeZone: "Europe/Belgrade" }).format(date);
}

/** Feedback 10.12.2026: reklamacije prijavljene preko obrasca na sajtu. */
export default function AdminComplaints({ api }: { api: Api }) {
  const [complaints, setComplaints] = useState<Complaint[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ complaints: Complaint[] }>("/api/admin/complaints");
      setComplaints(result.complaints);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reklamacije trenutno nisu dostupne.");
    } finally {
      setBusy(false);
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="panel admin-complaints" aria-labelledby="admin-complaints-title">
      <div className="admin-complaints-head">
        <div>
          <h2 id="admin-complaints-title">Reklamacije sa sajta</h2>
          <p>
            Prijave iz obrasca na stranici Reklamacije. Kupac odmah dobija potvrdu sa evidencijskim brojem, a
            prodavnica mejl. Odgovor kupcu je obavezan u roku od 8 dana.
          </p>
        </div>
        <button className="button" type="button" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={16} className={busy ? "account-spin" : ""} aria-hidden="true" />
          Osveži
        </button>
      </div>
      {error && (
        <p className="admin-complaints-error" role="alert">
          <TriangleAlert size={17} aria-hidden="true" /> {error}
        </p>
      )}
      {busy && !complaints ? (
        <p className="admin-complaints-empty" role="status">
          <LoaderCircle size={18} className="account-spin" aria-hidden="true" /> Učitavamo reklamacije…
        </p>
      ) : complaints && complaints.length === 0 ? (
        <p className="admin-complaints-empty">Još nema prijavljenih reklamacija.</p>
      ) : (
        <ul className="admin-complaints-list">
          {(complaints ?? []).map((item) => (
            <li key={item.id}>
              <div className="admin-complaints-top">
                <strong>{item.reference}</strong>
                <span>Primljeno {dateTime(item.created_at)}</span>
                <span className="admin-complaints-due">Odgovor do {answerDue(item.created_at)}</span>
              </div>
              <h3>{item.product}</h3>
              <p className="admin-complaints-description">{item.description}</p>
              <dl>
                <div><dt>Kupac</dt><dd>{item.full_name}</dd></div>
                <div><dt>Porudžbina ili račun</dt><dd>{item.order_reference}</dd></div>
                <div><dt>Datum kupovine</dt><dd>{purchaseDate(item.purchase_date)}</dd></div>
                {item.remedy && <div><dt>Željeno rešenje</dt><dd>{remedies[item.remedy] ?? item.remedy}</dd></div>}
              </dl>
              <div className="admin-complaints-contact">
                <a className="button button-light" href={`mailto:${item.email}?subject=${encodeURIComponent(`Reklamacija ${item.reference}`)}`}>
                  <Mail size={16} aria-hidden="true" /> {item.email}
                </a>
                <a className="button button-light" href={`tel:${item.phone.replace(/[^\d+]/g, "")}`}>
                  <Phone size={16} aria-hidden="true" /> {item.phone}
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
