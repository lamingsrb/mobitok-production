"use client";

import { useRef, useState, type FormEvent } from "react";
import { Clipboard, Download, Mail } from "lucide-react";
import type { Language } from "@/lib/i18n";
import styles from "./customer-request-draft.module.css";

type RequestType = "complaint" | "withdrawal";
type Draft = { subject: string; body: string };

const text = {
  sr: {
    heading: "Kako možemo da pomognemo?",
    intro: "Izaberi vrstu zahteva i pripremi poruku koju ćeš poslati iz svog mejla.",
    choice: "Vrsta zahteva",
    complaint: "Reklamacija",
    withdrawal: "Odustanak od kupovine",
    complaintHint: "Artikal je neispravan ili ne odgovara porudžbini.",
    withdrawalHint: "Želiš da vratiš artikal bez navođenja razloga.",
    name: "Ime i prezime",
    reference: "Broj porudžbine ili računa (ako ga imaš)",
    products: "Artikal i količina",
    issue: "Opis problema",
    preferred: "Željeno rešenje (opciono)",
    address: "Adresa kupca",
    orderDate: "Datum porudžbine (ako ga znaš)",
    deliveryDate: "Datum prijema robe (ako ga znaš)",
    complaintSubject: "Reklamacija artikla",
    withdrawalSubject: "Izjava o odustanku od ugovora",
    withdrawalStatement: "Obaveštavam vas da odustajem od ugovora o kupovini sledeće robe.",
    seller: "Prodavac",
    sellerAddress: "Sedište prodavca",
    date: "Datum izjave",
    attachments: "U mejl možeš da priložiš račun ili drugi dokaz o kupovini i fotografije.",
    preparation: "Pripremi poruku",
    preview: "Pripremljena poruka",
    email: "Otvori mejl",
    copy: "Kopiraj tekst",
    download: "Preuzmi tekst",
    privacy: "Podaci se ne šalju i ne čuvaju na sajtu. Poruka je poslata tek kada je pošalješ iz svog mejla.",
    copied: "Tekst je kopiran.",
    copyFailed: "Kopiranje nije uspelo. Možeš označiti tekst ili ga preuzeti.",
    empty: "Popuni označeno polje.",
  },
  en: {
    heading: "How can we help?",
    intro: "Choose a request type and prepare a message to send from your email app.",
    choice: "Request type",
    complaint: "Product complaint",
    withdrawal: "Cancel a purchase",
    complaintHint: "The item is faulty or does not match your order.",
    withdrawalHint: "You want to return an item without giving a reason.",
    name: "Full name",
    reference: "Order or receipt number (if available)",
    products: "Item and quantity",
    issue: "Description of the problem",
    preferred: "Preferred solution (optional)",
    address: "Customer address",
    orderDate: "Order date (if known)",
    deliveryDate: "Delivery date (if known)",
    complaintSubject: "Product complaint",
    withdrawalSubject: "Notice of withdrawal from the purchase contract",
    withdrawalStatement: "I hereby withdraw from the contract for the purchase of the goods listed below.",
    seller: "Seller",
    sellerAddress: "Seller address",
    date: "Date of notice",
    attachments: "You can attach a receipt or other proof of purchase, and photos, to your email.",
    preparation: "Prepare message",
    preview: "Prepared message",
    email: "Open email app",
    copy: "Copy text",
    download: "Download text",
    privacy: "Your details are not sent to or stored on this website. Send the message yourself from your email app.",
    copied: "Text copied.",
    copyFailed: "Could not copy. You can select the text or download it.",
    empty: "Fill in the highlighted field.",
  },
} as const;

type Props = { language: Language; email: string | null; companyName: string | null; companyAddress: string | null };

export function CustomerRequestDraft({ language, email, companyName, companyAddress }: Props) {
  const t = text[language];
  const [mode, setMode] = useState<RequestType>("complaint");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [feedback, setFeedback] = useState("");
  const preview = useRef<HTMLTextAreaElement>(null);
  const isComplaint = mode === "complaint";

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const blank = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-field][required]")]
      .find(field => !field.value.trim());
    if (blank) {
      blank.setCustomValidity(t.empty);
      blank.reportValidity();
      return;
    }

    // Inputs intentionally have no names: the details remain local even if the form has not hydrated yet.
    const read = (field: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${field}"]`)?.value.trim() || "";
    const row = (label: string, value: string) => value ? `${label}: ${value}` : null;
    const subject = isComplaint ? t.complaintSubject : t.withdrawalSubject;
    const reference = read("reference");
    const lines = [
      subject,
      "",
      ...(isComplaint ? [] : [row(t.seller, companyName || "MOBITOK"), row(t.sellerAddress, companyAddress || ""), "", t.withdrawalStatement, ""]),
      row(t.name, read("name")),
      row(t.reference, reference),
      row(t.products, read("products")),
      ...(isComplaint ? [row(t.issue, read("issue")), row(t.preferred, read("preferred"))] : [
        row(t.address, read("address")), row(t.orderDate, read("orderDate")), row(t.deliveryDate, read("deliveryDate")),
        row(t.date, new Intl.DateTimeFormat(language === "sr" ? "sr-Latn-RS" : "en-GB").format(new Date())),
      ]),
    ];
    setFeedback("");
    setDraft({ subject: reference ? `${subject} – ${reference}` : subject, body: lines.filter(line => line !== null).join("\n") });
  }

  const emailLink = draft && email
    ? `mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body.replace(/\n/g, "\r\n"))}`
    : null;

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(draft.body);
      setFeedback(t.copied);
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setFeedback(t.copyFailed);
    }
  }

  function download() {
    if (!draft) return;
    const url = URL.createObjectURL(new Blob([draft.body], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = isComplaint ? "reklamacija-mobitok.txt" : "odustanak-mobitok.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className={styles.panel} aria-labelledby="customer-request-title" lang={language}>
      <h2 id="customer-request-title" className={styles.heading}>{t.heading}</h2>
      <p className={styles.intro}>{t.intro}</p>
      <fieldset className={styles.choices}>
        <legend className="sr-only">{t.choice}</legend>
        {(["complaint", "withdrawal"] as const).map(value => (
          <label className={styles.choice} key={value}>
            <input type="radio" name="customer-request-type" checked={mode === value} onChange={() => { setMode(value); setDraft(null); setFeedback(""); }} />
            <span><strong>{t[value]}</strong><small>{t[`${value}Hint`]}</small></span>
          </label>
        ))}
      </fieldset>
      <form key={mode} className={styles.form} onSubmit={prepare} onChange={event => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) event.target.setCustomValidity("");
        setDraft(null);
        setFeedback("");
      }}>
        <div className={styles.fields}>
          <label>{t.name}<input data-field="name" autoComplete="name" maxLength={80} required /></label>
          <label>{t.reference}<input data-field="reference" maxLength={35} /></label>
          <label className={styles.full}>{t.products}<input data-field="products" maxLength={150} required /></label>
          {isComplaint ? (
            <>
              <label className={styles.full}>{t.issue}<textarea data-field="issue" rows={3} maxLength={400} required /></label>
              <label className={styles.full}>{t.preferred}<input data-field="preferred" maxLength={120} /></label>
            </>
          ) : (
            <>
              <label className={styles.full}>{t.address}<input data-field="address" autoComplete="street-address" maxLength={160} required /></label>
              <label>{t.orderDate}<input data-field="orderDate" type="date" /></label>
              <label>{t.deliveryDate}<input data-field="deliveryDate" type="date" /></label>
            </>
          )}
        </div>
        <p className={styles.privacy}>{t.privacy}</p>
        <button className="button button-dark" type="submit">{t.preparation}</button>
      </form>
      {draft && (
        <div className={styles.draft}>
          <label>{t.preview}<textarea ref={preview} rows={8} value={draft.body} readOnly /></label>
          {isComplaint && <p className={styles.privacy}>{t.attachments}</p>}
          <div className={styles.actions}>
            {emailLink && <a className="button button-dark" href={emailLink}><Mail size={17} aria-hidden="true" />{t.email}</a>}
            <button className="button button-light" type="button" onClick={copy}><Clipboard size={17} aria-hidden="true" />{t.copy}</button>
            <button className="button button-light" type="button" onClick={download}><Download size={17} aria-hidden="true" />{t.download}</button>
          </div>
        </div>
      )}
      <p className={styles.status} role="status">{feedback || (draft ? t.preview : "")}</p>
    </section>
  );
}
