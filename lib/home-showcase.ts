// Sadrzaj nove pocetne strane i trake u boji ispod zaglavlja (feedback 02.12.2026, video
// IMG_4085: pocetna po primeru koji je klijent poslao). Klijent ce naknadno poslati 6-7 udarnih podgrupa,
// tekst bocnih banera i stavke trake, pa je sve ovde na jednom mestu: izmena redosleda ili
// teksta ne dira komponente. Do tada stoje podgrupe koje imaju najvise artikala u ponudi.
//
// kategorija i podkategorija su kljucevi iz kataloga (lib/catalog.ts i lib/catalog-taxonomy.ts),
// isti kao u adresi /katalog?kategorija=...&podkategorija=...

export type HomeTon = "ljubicasta" | "mint" | "breskva" | "plava" | "tamna" | "limeta" | "roze";

export type HomePromo = {
  kategorija: string;
  podkategorija?: string;
  // Kratka oznaka iznad naslova (npr. kategorija).
  oznaka: string;
  naslov: string;
  tekst: string;
  dugme: string;
  ton: HomeTon;
};

// Setajuci baner u sredini: 6-7 udarnih podgrupa, svaka sa svojim artiklima iz kataloga.
export const HOME_SLIDES: readonly HomePromo[] = [
  { kategorija: "mobilni", podkategorija: "maske", oznaka: "Mobilna oprema", naslov: "Maske za telefone", tekst: "Zaštita i stil za tvoj model, od iPhone-a do Xiaomi-ja.", dugme: "Pogledaj maske", ton: "ljubicasta" },
  { kategorija: "mobilni", podkategorija: "stakla", oznaka: "Mobilna oprema", naslov: "Zaštitna stakla", tekst: "Ekran bez ogrebotina, uz staklo baš za tvoj telefon.", dugme: "Pogledaj stakla", ton: "plava" },
  { kategorija: "audio", podkategorija: "slusalice-bluetooth", oznaka: "Slušalice i zvučnici", naslov: "Bluetooth slušalice", tekst: "Tvoja muzika i pozivi, bez kablova.", dugme: "Pogledaj slušalice", ton: "breskva" },
  { kategorija: "satovi", podkategorija: "pametni-satovi", oznaka: "Pametni satovi", naslov: "Pametni satovi", tekst: "Koraci, puls i poruke na tvom zglobu.", dugme: "Pogledaj satove", ton: "mint" },
  { kategorija: "mobilni", podkategorija: "powerbank", oznaka: "Mobilna oprema", naslov: "Powerbank", tekst: "Energija za ceo dan, gde god da si.", dugme: "Pogledaj powerbank", ton: "limeta" },
  { kategorija: "gejming", oznaka: "Gejming", naslov: "Gejming oprema", tekst: "Miševi, tastature, slušalice i stolice za svaki potez.", dugme: "Pogledaj gejming", ton: "tamna" },
  { kategorija: "laptop", podkategorija: "laptop-punjaci", oznaka: "Laptop i oprema", naslov: "Punjači za laptop", tekst: "Izaberi brend, pa snagu, napon i konektor.", dugme: "Pogledaj punjače", ton: "roze" },
];

// Dva uska banera sa strane (vide se na sirokom ekranu).
export const HOME_SIDE_BANNERS: { levo: HomePromo; desno: HomePromo } = {
  levo: { kategorija: "mobilni", podkategorija: "punjaci", oznaka: "Izdvajamo", naslov: "Punjači i kablovi", tekst: "Brzo punjenje za svaki telefon.", dugme: "Pogledaj ponudu", ton: "ljubicasta" },
  desno: { kategorija: "audio", podkategorija: "zvucnici", oznaka: "Izdvajamo", naslov: "Bluetooth zvučnici", tekst: "Zvuk koji nosiš sa sobom.", dugme: "Pogledaj ponudu", ton: "breskva" },
};

// Traka u boji ispod zaglavlja. Redosled i tekst odredjuje klijent; do tada vode na
// postojece strane prodavnice.
export const NAV_STRIP_LINKS: readonly { label: string; href: string }[] = [
  { label: "Početna", href: "/" },
  { label: "Novo u ponudi", href: "/katalog?sort=newest" },
  { label: "Blog", href: "/blog" },
  { label: "Mobilna oprema", href: "/katalog?kategorija=mobilni" },
  { label: "Laptop i oprema", href: "/katalog?kategorija=laptop" },
  { label: "Pametan izbor", href: "/vodic" },
  { label: "Za firme", href: "/b2b" },
  { label: "Dostava i plaćanje", href: "/dostava" },
  { label: "Kontakt", href: "/podrska" },
  // Feedback 10.12.2026: online prijava reklamacije, posle Kontakta.
  { label: "Reklamacije", href: "/reklamacije" },
];

// Broj najnovijih artikala ispod banera (redovi po cetiri kartice).
export const HOME_NEWEST_COUNT = 12;
