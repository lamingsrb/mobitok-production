// Znakovi brendova za plocice laptop opreme (feedback 02.12.2026, video 3 i 4): okrugao
// znak i naziv brenda ispod, bez broja artikala. SVG fajlovi u public/brands su iz Simple
// Icons (CC0): ostavljena je samo jedna putanja i boja brenda. Brend bez fajla dobija
// inicijale u istom krugu, pa plocica nikad ne ostaje prazna.
const LOGOS: Record<string, string> = {
  acer: "/brands/acer.svg",
  apple: "/brands/apple.svg",
  asus: "/brands/asus.svg",
  dell: "/brands/dell.svg",
  fujitsu: "/brands/fujitsu.svg",
  hp: "/brands/hp.svg",
  lenovo: "/brands/lenovo.svg",
  msi: "/brands/msi.svg",
  samsung: "/brands/samsung.svg",
  sony: "/brands/sony.svg",
  toshiba: "/brands/toshiba.svg",
};

const kljuc = (tekst: string) => tekst.trim().toLowerCase();

// "Fujitsu Siemens" i "HP Compaq" koriste znak prve reci.
export function brandLogo(brand: string): string | null {
  const ceo = kljuc(brand);
  return LOGOS[ceo] ?? LOGOS[ceo.split(/[\s/-]+/)[0] ?? ""] ?? null;
}

// Inicijali za brend bez znaka: kratko ime ostaje celo (IBM, LG), duze daje prva slova reci.
export function brandInitials(brand: string): string {
  const reci = brand.trim().split(/[\s/-]+/).filter(Boolean);
  if (!reci.length) return "?";
  if (reci.length === 1) return reci[0].length <= 4 ? reci[0].toUpperCase() : reci[0].slice(0, 2).toUpperCase();
  return reci.slice(0, 2).map((rec) => rec[0]).join("").toUpperCase();
}
