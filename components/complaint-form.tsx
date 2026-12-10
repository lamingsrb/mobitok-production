"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck, LoaderCircle, MessageSquareText, PackageCheck, TriangleAlert } from "lucide-react";
import { useStore } from "./store-context";
import "./complaint-form.css";

// Feedback 10.12.2026 (video 5): „posle Kontakta dodaj Reklamacije … da ljudi
// mogu reklamaciju da prijave direktno na sajtu, online“. Uzor je bio obrazac
// jedne druge prodavnice, ali tekst je naš.
const text = {
  sr: {
    eyebrow: "PRIJAVA REKLAMACIJE",
    title: "Prijavi reklamaciju.",
    intro: "Ako artikal ima nedostatak ili ne odgovara porudžbini, popuni obrazac ispod. Prijem potvrđujemo odmah, uz evidencijski broj.",
    name: "Ime i prezime",
    email: "E-mail adresa",
    phone: "Telefon",
    order: "Broj porudžbine ili računa",
    orderHint: "Nalazi se u mejlu potvrde porudžbine ili na računu.",
    date: "Datum kupovine",
    product: "Artikal",
    productHint: "Naziv artikla ili šifra sa računa.",
    description: "Opis problema",
    descriptionHint: "Opiši kada se problem pojavio i kako se manifestuje.",
    remedy: "Šta želiš da uradimo?",
    remedyNone: "Izaberi (nije obavezno)",
    remedies: {
      repair: "Popravka",
      replacement: "Zamena",
      price_reduction: "Umanjenje cene",
      refund: "Povraćaj novca",
      unsure: "Nisam siguran/a",
    },
    privacy: "Podatke iz obrasca koristimo samo za obradu reklamacije.",
    privacyLink: "Informacija o privatnosti",
    submit: "Pošalji reklamaciju",
    sending: "Šaljemo…",
    failed: "Reklamacija nije poslata. Proveri vezu i pokušaj ponovo.",
    doneTitle: "Reklamacija je primljena.",
    doneNumber: "Evidencijski broj",
    doneMail: (email: string) => `Potvrdu smo poslali na ${email}. Ako imaš fotografiju artikla ili račun, pošalji ih kao odgovor na taj mejl.`,
    doneShip: "Artikal ne šalji dok ti ne odgovorimo. Javićemo ti kako i gde da ga predaš.",
    another: "Prijavi još jednu reklamaciju",
    stepsTitle: "Kako teče reklamacija",
    steps: [
      ["Prijava", "Popuni obrazac. Odmah dobijaš evidencijski broj i potvrdu na mejl."],
      ["Odgovor za 8 dana", "Najkasnije u roku od 8 dana od prijema javljamo da li prihvatamo reklamaciju i kako je rešavamo."],
      ["Rešenje", "Reklamaciju rešavamo najkasnije u roku od 15 dana, odnosno 30 dana za tehničku robu."],
    ],
    rights: "Prava kupca, odustanak od kupovine i obrazac za odustanak su na stranici",
    rightsLink: "Povrat i reklamacije",
  },
  en: {
    eyebrow: "PRODUCT COMPLAINT",
    title: "File a complaint.",
    intro: "If an item is faulty or does not match your order, fill in the form below. We confirm receipt right away with a reference number.",
    name: "Full name",
    email: "Email address",
    phone: "Phone",
    order: "Order or receipt number",
    orderHint: "You can find it in the order confirmation email or on the receipt.",
    date: "Purchase date",
    product: "Item",
    productHint: "Item name or the code from the receipt.",
    description: "Description of the problem",
    descriptionHint: "Describe when the problem started and how it shows.",
    remedy: "What would you like us to do?",
    remedyNone: "Choose (optional)",
    remedies: {
      repair: "Repair",
      replacement: "Replacement",
      price_reduction: "Price reduction",
      refund: "Refund",
      unsure: "Not sure",
    },
    privacy: "We use the data from this form only to process your complaint.",
    privacyLink: "Privacy notice",
    submit: "Send complaint",
    sending: "Sending…",
    failed: "The complaint was not sent. Check your connection and try again.",
    doneTitle: "Your complaint has been received.",
    doneNumber: "Reference number",
    doneMail: (email: string) => `We sent a confirmation to ${email}. If you have a photo of the item or the receipt, send it as a reply to that email.`,
    doneShip: "Please do not send the item before we reply. We will tell you how and where to hand it over.",
    another: "File another complaint",
    stepsTitle: "How a complaint works",
    steps: [
      ["Report", "Fill in the form. You get a reference number and an email confirmation right away."],
      ["Reply within 8 days", "Within 8 days of receipt we tell you whether we accept the complaint and how we will resolve it."],
      ["Resolution", "We resolve the complaint within 15 days, or 30 days for technical goods."],
    ],
    rights: "Consumer rights, withdrawal and the withdrawal form are on the page",
    rightsLink: "Returns and complaints",
  },
} as const;

type Remedy = keyof (typeof text)["sr"]["remedies"];

function belgradeToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export default function ComplaintForm() {
  const { language } = useStore();
  const c = text[language === "en" ? "en" : "sr"];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ reference: string; email: string } | null>(null);
  // Isti ključ za ponovljen pokušaj istog obrasca: server ne pravi drugu prijavu.
  const requestKey = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  // Stranica se servira iz keša, pa se današnji datum računa tek u pregledaču.
  const [today, setToday] = useState<string>();
  useEffect(() => setToday(belgradeToday()), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    requestKey.current ??= crypto.randomUUID();
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/complaints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestKey: requestKey.current,
          fullName: value("fullName"),
          email: value("email"),
          phone: value("phone"),
          orderReference: value("orderReference"),
          purchaseDate: value("purchaseDate"),
          product: value("product"),
          description: value("description"),
          ...(value("remedy") ? { remedy: value("remedy") } : {}),
          ...(value("website") ? { website: value("website") } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || typeof payload.reference !== "string") {
        setError(typeof payload.error === "string" ? payload.error : c.failed);
        return;
      }
      setDone({ reference: payload.reference, email: value("email") });
      requestKey.current = null;
      window.requestAnimationFrame(() => resultRef.current?.focus());
    } catch {
      setError(c.failed);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <span className="eyebrow">{c.eyebrow}</span>
      <h1>{c.title}</h1>
      <p className="complaint-intro">{c.intro}</p>
      <div className="complaint-layout">
        {done ? (
          <div className="complaint-done" ref={resultRef} tabIndex={-1} role="status">
            <CheckCircle2 size={30} aria-hidden="true" />
            <h2>{c.doneTitle}</h2>
            <p className="complaint-number">
              {c.doneNumber}: <strong data-testid="complaint-reference">{done.reference}</strong>
            </p>
            <p>{c.doneMail(done.email)}</p>
            <p>{c.doneShip}</p>
            <button
              className="button"
              type="button"
              onClick={() => {
                setDone(null);
                window.requestAnimationFrame(() => formRef.current?.querySelector("input")?.focus());
              }}
            >
              {c.another}
            </button>
          </div>
        ) : (
          <form className="complaint-form panel" ref={formRef} onSubmit={(event) => void submit(event)}>
            <div className="complaint-grid">
              <div className="complaint-field">
                <label htmlFor="complaint-name">{c.name}</label>
                <input id="complaint-name" name="fullName" autoComplete="name" required minLength={3} maxLength={120} disabled={pending} />
              </div>
              <div className="complaint-field">
                <label htmlFor="complaint-email">{c.email}</label>
                <input id="complaint-email" name="email" type="email" autoComplete="email" required maxLength={254} disabled={pending} />
              </div>
              <div className="complaint-field">
                <label htmlFor="complaint-phone">{c.phone}</label>
                <input id="complaint-phone" name="phone" type="tel" autoComplete="tel" required minLength={7} maxLength={24} inputMode="tel" placeholder="060 123 4567" disabled={pending} />
              </div>
              <div className="complaint-field">
                <label htmlFor="complaint-order">{c.order}</label>
                <input id="complaint-order" name="orderReference" required minLength={3} maxLength={60} placeholder="MT-…" disabled={pending} aria-describedby="complaint-order-hint" />
                <small id="complaint-order-hint">{c.orderHint}</small>
              </div>
              <div className="complaint-field">
                <label htmlFor="complaint-date">{c.date}</label>
                <input id="complaint-date" name="purchaseDate" type="date" required min="2020-01-01" max={today} disabled={pending} />
              </div>
              <div className="complaint-field">
                <label htmlFor="complaint-product">{c.product}</label>
                <input id="complaint-product" name="product" required minLength={2} maxLength={200} disabled={pending} aria-describedby="complaint-product-hint" />
                <small id="complaint-product-hint">{c.productHint}</small>
              </div>
              <div className="complaint-field full">
                <label htmlFor="complaint-description">{c.description}</label>
                <textarea id="complaint-description" name="description" rows={5} required minLength={10} maxLength={2000} disabled={pending} aria-describedby="complaint-description-hint" />
                <small id="complaint-description-hint">{c.descriptionHint}</small>
              </div>
              <div className="complaint-field full">
                <label htmlFor="complaint-remedy">{c.remedy}</label>
                <select id="complaint-remedy" name="remedy" defaultValue="" disabled={pending}>
                  <option value="">{c.remedyNone}</option>
                  {(Object.keys(c.remedies) as Remedy[]).map((key) => (
                    <option key={key} value={key}>{c.remedies[key]}</option>
                  ))}
                </select>
              </div>
              {/* Ljudi ovo polje ne vide; popunjava ga samo automatski spam. */}
              <div className="complaint-trap" aria-hidden="true">
                <label>
                  Website
                  <input name="website" tabIndex={-1} autoComplete="off" />
                </label>
              </div>
            </div>
            <p className="complaint-privacy">
              {c.privacy} <Link href="/privatnost">{c.privacyLink}</Link>.
            </p>
            {error && (
              <p className="complaint-error" role="alert">
                <TriangleAlert size={18} aria-hidden="true" /> {error}
              </p>
            )}
            <button className="button button-dark complaint-submit" type="submit" disabled={pending}>
              {pending ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : <MessageSquareText size={18} aria-hidden="true" />}
              {pending ? c.sending : c.submit}
            </button>
          </form>
        )}
        <aside className="complaint-steps" aria-labelledby="complaint-steps-title">
          <h2 id="complaint-steps-title">{c.stepsTitle}</h2>
          <ol>
            {c.steps.map(([title, body], index) => (
              <li key={title}>
                <span aria-hidden="true">{index === 0 ? <ClipboardCheck size={18} /> : index === 1 ? <MessageSquareText size={18} /> : <PackageCheck size={18} />}</span>
                <div>
                  <strong>{title}</strong>
                  <p>{body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p>
            {c.rights} <Link href="/povrat-i-reklamacije">{c.rightsLink}</Link>.
          </p>
        </aside>
      </div>
    </>
  );
}
