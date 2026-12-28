// Adresnica i prijemna knjiga za pošiljke registrovane kroz WSP. Pošta ne vraća gotov dokument, pa ih štampa
// pošiljalac. Raspored, nazivi i redosled polja prate odobreni primer koji je Pošta poslala 28.12.2026.
// Bez stanja i pregledača, da bi isti prikaz radio i u skripti za probne pošiljke.
import { code128 } from "@/lib/code128";
import type { PostExpressLabel } from "@/lib/post-express";
import { PostExpressLogo } from "./post-express-logo";

const number = (value: number, digits: number) =>
  value.toLocaleString("sr-Latn-RS", { minimumFractionDigits: 2, maximumFractionDigits: digits });
const money = (para: number) => para ? number(para / 100, 2) : "";
const plain = (para: number) => para ? (para / 100).toFixed(2) : "";
const day = (date: string) => date.split("-").reverse().map(Number).join(".");
const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade", dateStyle: "short", timeStyle: "medium" });
const stamp = (at: Date) => clock.format(at).replace(/^\S+/, day);
const payer = (label: PostExpressLabel) => label.payer === "POF" ? "Pošiljalac po fakturi" : "Pošiljalac u gotovini";
const contact = (party: PostExpressLabel["sender"]) => party.contact || party.name.split(" ")[0];

// Koliko redova zauzima tekst kada u red staje dati broj znakova.
function rowsOf(text: string, width: number) {
  let rows = 1, used = 0;
  for (const word of text.split(" ")) {
    if (used && used + 1 + word.length > width) { rows++; used = 0; }
    used += (used ? 1 : 0) + word.length;
    rows += Math.ceil(used / width) - 1;
  }
  return rows;
}
// Dugačko ime ili ulica dobijaju manja slova. Pošta, PAK i telefon tako uvek ostaju u okviru.
export function recipientSize(party: PostExpressLabel["recipient"]) {
  const lines = [party.name, party.street, party.city, party.office, "PAK " + party.pak, contact(party) + "  " + party.phone];
  return [12, 11, 10, 9, 8].find(size => lines.reduce((sum, line) => sum + rowsOf(line, Math.floor(235 / size)), 0) * size * 1.18 <= 93) ?? 7;
}

function Barcode({ value }: { value: string }) {
  const widths = code128(value);
  const starts = widths.map((_, index) => widths.slice(0, index).reduce((sum, width) => sum + width, 0));
  return (
    <svg className="pe-barcode" viewBox={"0 0 30 " + widths.reduce((sum, width) => sum + width, 0)} preserveAspectRatio="none" shapeRendering="crispEdges" role="img" aria-label={"Bar-kod " + value}>
      {widths.map((width, index) => index % 2 === 0 && <rect key={index} x={0} y={starts[index]} width={30} height={width} fill="#000" />)}
    </svg>
  );
}

function Party({ title, party, size }: { title: string; party: PostExpressLabel["sender"]; size?: number }) {
  return (
    <fieldset className={size ? "pe-recipient" : "pe-sender"} style={size ? { fontSize: size + "pt" } : undefined}>
      <legend>{title}</legend>
      {[party.name, party.street, party.city, party.office, "PAK " + party.pak].map((line, index) => <p key={index}>{line}</p>)}
      <p className="pe-person"><span>{size ? contact(party) : party.contact}</span><span>{party.phone}</span></p>
    </fieldset>
  );
}

const Row = ({ name, children }: { name: string; children?: string }) => <p><b>{name}:</b> {children}</p>;

export function PostExpressLabelSheet({ label }: { label: PostExpressLabel }) {
  const contract = label.payer === "POF";
  return (
    <article className="pe-label" data-number={label.number}>
      <PostExpressLogo className="pe-logo" />
      <p className="pe-contact">www.postexpress.rs<br />0800/100-808 | 011/3-607-607<br /><b>Datum prijema:</b> {day(label.date)}</p>
      <strong className="pe-b2b">B2B</strong>
      <b className="pe-number">{label.number}</b>
      <Barcode value={label.number} />
      <Party title="Pošiljalac" party={label.sender} />
      <Party title="Primalac" party={label.recipient} size={recipientSize(label.recipient)} />
      <p className="pe-order">mobitok.rs #{label.reference}</p>
      <div className="pe-data">
        <h3>{label.service}</h3>
        <section>
          <Row name="Posebne usluge">{label.services.join(",")}</Row>
          <Row name="Vrednost">{money(label.valuePara)}</Row>
          <Row name="Otkupnina">{money(label.codPara)}</Row>
          <Row name="Vrsta otkupnog dokumenta">{label.codPara ? "N" : ""}</Row>
          <Row name="Šifra plaćanja">{label.paymentCode}</Row>
          <Row name="Br. TR">{label.account}</Row>
          <Row name="Model">{label.model}</Row>
          <Row name="Poziv na br">{label.paymentReference}</Row>
          <Row name="TID" />
        </section>
        <section className="pe-content">
          <Row name="Masa">{number(label.weightGrams / 1000, 3) + " kg"}</Row>
          <Row name="Sadržaj">{label.content}</Row>
        </section>
        <section>
          <p className="pe-payer"><b>{payer(label)}</b></p>
          <Row name="Poštarina">{contract ? "Po ugovoru" : money(label.postagePara)}</Row>
          <Row name="Poštarina za OTK">{contract ? "Po ugovoru" : ""}</Row>
        </section>
        {/* Napomenu Pošta ne dobija elektronski, pa mora cela da stane na papir. */}
        <section className="pe-note" style={{ fontSize: label.note.length > 110 ? "5.7pt" : label.note.length > 70 ? "6.5pt" : "7.1pt" }}><Row name="Napomena">{label.note}</Row></section>
      </div>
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

export function PostExpressBook({ labels, printedAt }: { labels: PostExpressLabel[]; printedAt: Date }) {
  const sender = labels[0].sender;
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label.service, (counts.get(label.service) ?? 0) + 1);
  const sent = labels.map(label => label.registeredAt ?? "").sort().at(-1);
  const facts: [string, string][] = [
    ["Naziv pošiljaoca", sender.name], ["Ulica i broj", sender.street], ["Poštanski broj i mesto", sender.office],
    ["Kontakt telefon i osoba", [sender.contact, sender.phone].filter(Boolean).join(" ")],
  ];
  const dates: [string, string][] = [
    ["Datum formiranja", day(labels.map(label => label.date).sort().at(-1)!)],
    ["Datum i vreme slanja", sent ? stamp(new Date(sent)) : ""], ["Datum i vreme štampe", stamp(printedAt)],
  ];
  const list = (rows: [string, string][]) => <dl>{rows.map(([name, value]) => <div key={name}><dt>{name}:</dt><dd>{value}</dd></div>)}</dl>;
  const heads = [["R.br./", "ID"], ["Prijemni broj"], ["Vrsta usluge/", "Način plaćanja"], ["Primalac"], ["Adresa / PAK"], ["Poštanski broj i naziv/", "Država"],
    ["Kontakt osoba/", "Telefon"], ["Vrednost"], ["Otkupnina"], ["Masa", "(grama)"], ["Sadržaj"], ["Poštarina"], ["Napomena"]];
  const rows = labels.map((label, index) => (
    <tr key={label.number}>
      <td>{index + 1}</td>
      <td><div><span>{label.number}</span><small>{label.reference}</small></div></td>
      <td><div><span>{label.service}</span><small>{payer(label)}</small></div></td>
      <td>{label.recipient.name}</td>
      <td>{label.recipient.street}<br />PAK: {label.recipient.pak}</td>
      <td>{label.recipient.office}</td>
      <td><div><span>{contact(label.recipient)}</span><span>{label.recipient.phone}</span></div></td>
      <td>{plain(label.valuePara)}</td>
      <td>{plain(label.codPara)}</td>
      <td>{label.weightGrams}</td>
      <td>{label.content}</td>
      <td><div><span /><span>{plain(label.postagePara)}</span></div></td>
      <td>{label.codPara ? "OTK" : ""}</td>
    </tr>
  ));
  return (
    <article className="pe-book">
      <header>
        <div><PostExpressLogo className="pe-book-logo" /><strong>B2B</strong></div>
        <div><h2>PRIJEMNA KNJIGA - LIST</h2>{list(facts)}</div>
        {list(dates)}
      </header>
      <table>
        <thead><tr>{heads.map(lines => <th scope="col" key={lines[0]}>{lines[0]}{lines[1] && <><br />{lines[1]}</>}</th>)}</tr></thead>
        <tbody>{rows.slice(0, -1)}</tbody>
        {/* Zbir i potpisi ne smeju da ostanu sami na strani, zato su nedeljivi od poslednje pošiljke. */}
        <tbody className="pe-last">
          {rows.at(-1)}
          <tr><td className="pe-closing" colSpan={heads.length}>
            <p className="pe-count">{[...counts].map(([service, count]) => service + ": " + count).join(" · ")}</p>
            <p className="pe-total"><span>UKUPNO KOMADA: {labels.length}</span><span>{plain(labels.reduce((sum, label) => sum + label.postagePara, 0))}</span></p>
            <footer>{["Potpis pošiljaoca:", "Datum i vreme preuzimanja pošiljaka", "Potpis zaposlenog na prijemu"].map(text => <span key={text}>{text}</span>)}</footer>
          </td></tr>
        </tbody>
      </table>
    </article>
  );
}
