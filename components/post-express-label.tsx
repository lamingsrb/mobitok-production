// Adresnica i prijemna knjiga za pošiljke registrovane kroz WSP. Pošta ne vraća gotov dokument,
// pa ih štampa pošiljalac. Bez stanja i pregledača, da bi isti prikaz radio i u skripti za probne pošiljke.
import { code128 } from "@/lib/code128";
import type { PostExpressLabel } from "@/lib/post-express";
import { prikazIznosa } from "@/lib/pricing";

const money = (para: number) => prikazIznosa(para / 100) + " RSD";
const day = (date: string) => date.split("-").reverse().join(".") + ".";
const postage = (label: PostExpressLabel) => label.codPara ? "Po ugovoru" : money(label.postagePara);
const payer = (label: PostExpressLabel) => label.payer === "POF" ? "Pošiljalac po fakturi" : "Pošiljalac u gotovini";

function Barcode({ value }: { value: string }) {
  const widths = code128(value);
  const starts = widths.map((_, index) => widths.slice(0, index).reduce((sum, width) => sum + width, 10));
  const length = widths.reduce((sum, width) => sum + width, 20);
  return (
    <svg className="pe-barcode" viewBox={"0 0 30 " + length} preserveAspectRatio="none" shapeRendering="crispEdges" role="img" aria-label={"Bar-kod " + value}>
      {widths.map((width, index) => index % 2 === 0 && <rect key={index} x={0} y={starts[index]} width={30} height={width} fill="#000" />)}
    </svg>
  );
}

function Party({ title, party }: { title: string; party: PostExpressLabel["sender"] }) {
  return (
    <section>
      <h3>{title}</h3>
      <strong>{party.name}</strong>
      <span>{party.street}</span>
      {!party.office.toUpperCase().includes(party.city.toUpperCase()) && <span>{party.city}</span>}
      <span><b className="pe-office">{party.office}</b> <span className="pe-nowrap">PAK {party.pak}</span></span>
      <span>{[party.contact, party.phone].filter(Boolean).join(" · ")}</span>
    </section>
  );
}

export function PostExpressLabelSheet({ label }: { label: PostExpressLabel }) {
  const rows: [string, string][] = [
    ["Usluga", label.service],
    ["Posebne usluge", label.services.join(", ") || "—"],
    ["Vrednost", label.valuePara ? money(label.valuePara) : "—"],
    ["Otkupnina", label.codPara ? money(label.codPara) : "—"],
    ...(label.codPara ? [
      ["Dokument, šifra plaćanja", "N, " + label.paymentCode], ["Račun", label.account],
      ["Poziv na broj", label.model + " " + label.paymentReference],
    ] as [string, string][] : []),
    ["Masa", label.weightGrams + " g"], ["Sadržaj", label.content],
    ["Poštarinu plaća", payer(label)], ["Poštarina", postage(label)],
  ];
  return (
    <article className="pe-label" data-number={label.number}>
      <div className="pe-strip"><Barcode value={label.number} /><b>{label.number}</b></div>
      <header><strong>POST EXPRESS</strong><span>www.postexpress.rs<br />0800/100-808, 011/3-607-607</span><span>Datum prijema<br /><b>{day(label.date)}</b></span></header>
      <div className="pe-parties"><Party title="Pošiljalac" party={label.sender} /><Party title="Primalac" party={label.recipient} /></div>
      <dl>{rows.map(([name, value]) => <div key={name} className={name === "Sadržaj" ? "pe-clamp" : undefined}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <footer>{label.reference}{label.note && " · Napomena: " + label.note}</footer>
    </article>
  );
}

export function PostExpressLabels({ labels }: { labels: PostExpressLabel[] }) {
  return Array.from({ length: Math.ceil(labels.length / 4) }, (_, page) => (
    <div className="pe-label-page" key={page}>
      {labels.slice(page * 4, page * 4 + 4).map(label => <PostExpressLabelSheet key={label.number} label={label} />)}
    </div>
  ));
}

export function PostExpressBook({ labels, printedAt }: { labels: PostExpressLabel[]; printedAt: string }) {
  const sender = labels[0].sender;
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label.service, (counts.get(label.service) ?? 0) + 1);
  const heads = ["R. br.", "Prijemni broj", "Usluga / plaćanje", "Primalac", "Adresa / PAK", "Pošta", "Telefon", "Vrednost", "Otkupnina", "Masa (g)", "Sadržaj", "Poštarina", "Napomena"];
  return (
    <article className="pe-book">
      <header>
        <div><strong>PRIJEMNA KNJIGA — POST EXPRESS</strong><span>{sender.name}, {sender.street}, {sender.office} · {sender.phone}</span></div>
        <span>Odštampano {printedAt}</span>
      </header>
      <table>
        <thead><tr>{heads.map(head => <th scope="col" key={head}>{head}</th>)}</tr></thead>
        <tbody>{labels.map((label, index) => (
          <tr key={label.number}>
            {[index + 1, label.number, label.service + ", " + payer(label), label.recipient.name, label.recipient.street + ", PAK " + label.recipient.pak,
              label.recipient.office, <span className="pe-nowrap" key="phone">{label.recipient.phone}</span>, label.valuePara ? money(label.valuePara) : "—", label.codPara ? money(label.codPara) : "—",
              label.weightGrams, label.content, postage(label), [label.reference, label.note].filter(Boolean).join(" · ")].map((value, cell) => <td key={cell}>{value}</td>)}
          </tr>
        ))}</tbody>
      </table>
      <p>{[...counts].map(([service, count]) => service + ": " + count).join(" · ")}</p>
      <p><strong>UKUPNO KOMADA: {labels.length}</strong> · Otkupnina ukupno {money(labels.reduce((sum, label) => sum + label.codPara, 0))}</p>
      <footer><span>Predao: ______________________</span><span>Primio: ______________________</span><span>Datum i vreme: ______________________</span></footer>
    </article>
  );
}
