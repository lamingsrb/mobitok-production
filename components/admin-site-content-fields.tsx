"use client";

import { useId, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Image as ImageIcon, Trash2 } from "lucide-react";
import type { Taxonomy } from "@/lib/catalog-admin-types";
import type { HomeTon } from "@/lib/home-showcase";
import { siteLinkHref, type SiteBanner, type SiteLink, type SiteText } from "@/lib/site-content";
import type { SiteContentTranslate } from "./admin-site-content-media";

type CatalogSelection = { category: string; subcategory?: string };
type BannerImageKey = "desktopImage" | "mobileImage";
const tones = [
  ["ljubicasta", "Ljubičasta"], ["mint", "Mint"], ["breskva", "Breskva"], ["plava", "Plava"],
  ["tamna", "Tamna"], ["limeta", "Limeta"], ["roze", "Roze"],
] as const satisfies readonly (readonly [HomeTon, string])[];

export function SiteTextFields({ label, value, onChange, maxLength, t, multiline }: {
  label: string;
  value: SiteText;
  onChange: (text: SiteText) => void;
  maxLength: number;
  t: SiteContentTranslate;
  multiline?: boolean;
}) {
  const Field = multiline ? "textarea" : "input";
  return (
    <div className="site-editor-pair">
      <label className="site-editor-field">
        <span>{t(label)}</span>
        <Field lang="sr-Latn" maxLength={maxLength} value={value.sr}
          onChange={event => onChange({ ...value, sr: event.target.value })} />
      </label>
      <label className="site-editor-field">
        <span>{t(label)} (EN)</span>
        <Field lang="en" maxLength={maxLength} value={value.en ?? ""}
          onChange={event => onChange({ ...value, en: event.target.value })} />
      </label>
    </div>
  );
}

function CatalogFields({ value, onChange, taxonomy, t }: {
  value: CatalogSelection;
  onChange: (selection: CatalogSelection) => void;
  taxonomy: Taxonomy;
  t: SiteContentTranslate;
}) {
  const subcategories = taxonomy.subcategories(value.category);
  return (
    <div className="site-editor-pair">
      <label className="site-editor-field">
        <span>{t("Kategorija")}</span>
        <select value={value.category} onChange={event => onChange({ category: event.target.value })}>
          <option value="">{t("Izaberi kategoriju")}</option>
          {value.category && !taxonomy.groups.some(group => group.id === value.category) &&
            <option value={value.category}>{taxonomy.categoryName(value.category)}</option>}
          {taxonomy.groups.map(group => <option key={group.id} value={group.id}>{t(group.name)}</option>)}
        </select>
      </label>
      <label className="site-editor-field">
        <span>{t("Podgrupa")}</span>
        <select value={value.subcategory ?? ""} disabled={!value.category}
          onChange={event => onChange(event.target.value ? { ...value, subcategory: event.target.value } : { category: value.category })}>
          <option value="">{t("Cela kategorija")}</option>
          {value.subcategory && !subcategories.includes(value.subcategory) &&
            <option value={value.subcategory}>{taxonomy.subcategoryName(value.category, value.subcategory)}</option>}
          {subcategories.map(sub => <option key={sub} value={sub}>{t(taxonomy.subcategoryName(value.category, sub))}</option>)}
        </select>
      </label>
    </div>
  );
}

export function SiteLinkFields({ value, onChange, taxonomy, t }: {
  value: SiteLink;
  onChange: (link: SiteLink) => void;
  taxonomy: Taxonomy;
  t: SiteContentTranslate;
}) {
  return (
    <fieldset className="site-editor-link">
      <legend>{t("Odredište linka")}</legend>
      <label className="site-editor-field">
        <span>{t("Vrsta linka")}</span>
        <select value={value.type} onChange={event => onChange(event.target.value === "catalog"
          ? { type: "catalog", category: taxonomy.groups[0]?.id ?? "" }
          : { type: "path", path: siteLinkHref(value) })}>
          <option value="catalog">{t("Kategorija ili podgrupa")}</option>
          <option value="path">{t("Interna putanja")}</option>
        </select>
      </label>
      {value.type === "catalog" ? (
        <CatalogFields value={value} onChange={selection => onChange({ type: "catalog", ...selection })} taxonomy={taxonomy} t={t} />
      ) : (
        <label className="site-editor-field">
          <span>{t("Interna putanja")}</span>
          <input type="text" dir="ltr" placeholder="/katalog" maxLength={500} value={value.path}
            onChange={event => onChange({ type: "path", path: event.target.value })} />
          <small>{t("Unesi putanju koja počinje znakom /, na primer /katalog.")}</small>
        </label>
      )}
    </fieldset>
  );
}

export type RowActions = { up?: () => void; down?: () => void; remove: () => void };

export function SiteRowActions({ actions, label, t }: {
  actions: RowActions;
  label: string;
  t: SiteContentTranslate;
}) {
  return (
    <div className="site-editor-row-actions">
      <button type="button" className="button" aria-label={t("Pomeri gore") + ": " + label} disabled={!actions.up} onClick={actions.up}>
        <ArrowUp size={16} aria-hidden="true" />{t("Gore")}
      </button>
      <button type="button" className="button" aria-label={t("Pomeri dole") + ": " + label} disabled={!actions.down} onClick={actions.down}>
        <ArrowDown size={16} aria-hidden="true" />{t("Dole")}
      </button>
      <button type="button" className="button" aria-label={t("Ukloni") + ": " + label} onClick={actions.remove}>
        <Trash2 size={16} aria-hidden="true" />{t("Ukloni")}
      </button>
    </div>
  );
}

export function SiteImageField({ label, hint, name, blocked, change, t }: {
  label: string;
  hint: string;
  name?: string;
  blocked: boolean;
  change: (file?: File) => Promise<void> | void;
  t: SiteContentTranslate;
}) {
  const [error, setError] = useState("");
  const hintId = useId();
  return (
    <div className="site-editor-image-field">
      <label className="site-editor-field">
        <span>{t(label)}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" disabled={blocked} aria-describedby={hintId}
          onChange={async event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            setError("");
            try {
              await change(file);
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : t("Slika nije pripremljena. Pokušaj ponovo."));
            }
          }} />
      </label>
      <small id={hintId}>{t(hint)}</small>
      {name && <button className="button" type="button" aria-label={t("Ukloni sliku") + ": " + t(label)} onClick={() => { setError(""); void change(); }}>
        <Trash2 size={16} aria-hidden="true" />{t("Ukloni sliku")}
      </button>}
      {error && <p className="site-editor-error" role="alert">{error}</p>}
    </div>
  );
}

function BannerPreview({ banner, side, mobile, src, t }: {
  banner: SiteBanner;
  side: boolean;
  mobile: boolean;
  src: string | undefined;
  t: SiteContentTranslate;
}) {
  const label = t(mobile ? "Pregled na telefonu" : "Pregled na računaru");
  return (
    <figure className={"site-editor-preview" + (mobile ? " is-mobile" : "") + (side ? " is-side" : "")}>
      <figcaption>{label}</figcaption>
      <div className="site-editor-frame" data-mode={banner.mode} data-tone={banner.tone}>
        {banner.mode !== "image-only" && <div className="site-editor-preview-copy">
          {banner.eyebrow.sr && <small>{banner.eyebrow.sr}</small>}
          {banner.title.sr && <strong>{banner.title.sr}</strong>}
          {banner.description.sr && <span>{banner.description.sr}</span>}
          {banner.button.sr && <b>{banner.button.sr}</b>}
        </div>}
        {src ? (
          // Local object URLs show the exact crop before the image is sent.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={banner.mode === "image-only" ? banner.alt.sr : ""} />
        ) : <div className="site-editor-image-placeholder">
          <ImageIcon size={21} aria-hidden="true" />
          {t(banner.mode === "products" ? "Slike artikala iz kataloga" : "Slika nije izabrana")}
        </div>}
      </div>
    </figure>
  );
}

export function SiteBannerEditor({ id, banner, label, side, actions, onChange, changeImage, getImage, canUpload, taxonomy, t }: {
  id: string;
  banner: SiteBanner;
  label: string;
  side?: boolean;
  actions?: RowActions;
  onChange: (banner: SiteBanner) => void;
  changeImage: (key: BannerImageKey, file?: File) => Promise<void>;
  getImage: (name?: string) => string | undefined;
  canUpload: boolean;
  taxonomy: Taxonomy;
  t: SiteContentTranslate;
}) {
  const image = banner.mode !== "products";
  const imageOnly = banner.mode === "image-only";
  const textFields = [
    ["Oznaka", "eyebrow", 60], ["Naslov", "title", 100],
    ["Tekst", "description", 240], ["Natpis dugmeta", "button", 50],
  ] as const;
  const desktopHint = side
    ? imageOnly ? "Preporuka 360 × 1080 px (1:3)." : "Preporuka 600 × 600 px (1:1)."
    : imageOnly ? "Preporuka 1500 × 500 px (3:1)." : "Preporuka 1200 × 900 px (4:3).";
  const mobileHint = side
    ? "Preporuka 960 × 640 px (3:2). Dodaj sliku da se bočni baner prikaže na telefonu."
    : imageOnly ? "Preporuka 960 × 960 px (1:1). Prazno polje koristi sliku za računar."
      : "Preporuka 960 × 640 px (3:2). Prazno polje koristi sliku za računar.";

  return (
    <details className="site-editor-row" id={id}>
      <summary>
        <span><span>{label}</span><strong>{(imageOnly ? banner.alt.sr : banner.title.sr) || t("Bez naslova")}</strong></span>
        <span className="site-editor-row-status" data-enabled={banner.enabled}>{t(banner.enabled ? "Uključeno" : "Isključeno")}</span>
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <div className="site-editor-row-body">
        <div className="site-editor-toolbar">
          <label className="site-editor-check"><input type="checkbox" checked={banner.enabled}
            onChange={event => onChange({ ...banner, enabled: event.target.checked })} />{t("Prikaži baner")}</label>
          {actions && <SiteRowActions actions={actions} label={label} t={t} />}
        </div>
        <div className="site-editor-pair">
          <label className="site-editor-field">
            <span>{t("Način prikaza")}</span>
            <select value={banner.mode} onChange={event => {
              const mode = event.target.value as SiteBanner["mode"];
              onChange(mode === "products" ? { ...banner, mode, desktopImage: undefined, mobileImage: undefined }
                : { ...banner, mode });
            }}>
              <option value="products">{t("Tekst i artikli iz kataloga")}</option>
              <option value="image-text">{t("Tekst i sopstvena slika")}</option>
              <option value="image-only">{t("Samo slika")}</option>
            </select>
          </label>
          <label className="site-editor-field">
            <span>{t("Boja banera")}</span>
            <select value={banner.tone} onChange={event => onChange({ ...banner, tone: event.target.value as HomeTon })}>
              {tones.map(([value, name]) => <option key={value} value={value}>{t(name)}</option>)}
            </select>
          </label>
        </div>
        {!imageOnly && textFields.map(([name, key, limit]) => (
          <SiteTextFields key={key} label={name} value={banner[key]} onChange={value => onChange({ ...banner, [key]: value })}
            maxLength={limit} t={t} multiline={key === "description"} />
        ))}
        <SiteLinkFields value={banner.link} onChange={link => onChange({ ...banner, link })} taxonomy={taxonomy} t={t} />
        {!image && <fieldset className="site-editor-link">
          <legend>{t("Artikli u baneru")}</legend>
          <CatalogFields value={banner.products} onChange={products => onChange({ ...banner, products })} taxonomy={taxonomy} t={t} />
        </fieldset>}
        {image && <>
          <div className="site-editor-pair">
            <SiteImageField label="Slika za računar" hint={desktopHint} name={banner.desktopImage} blocked={!canUpload}
              change={file => changeImage("desktopImage", file)} t={t} />
            <SiteImageField label="Slika za telefon" hint={mobileHint} name={banner.mobileImage} blocked={!canUpload}
              change={file => changeImage("mobileImage", file)} t={t} />
          </div>
          {imageOnly && <>
            <SiteTextFields label="Opis slike (alt)" value={banner.alt} onChange={alt => onChange({ ...banner, alt })}
              maxLength={180} t={t} />
            <small>{t("Obavezan je opis slike koji prenosi poruku banera.")}</small>
          </>}
        </>}
        <div className="site-editor-previews">
          <BannerPreview banner={banner} side={!!side} mobile={false} src={image ? getImage(banner.desktopImage) : undefined} t={t} />
          <BannerPreview banner={banner} side={!!side} mobile
            src={image ? getImage(banner.mobileImage ?? (side ? undefined : banner.desktopImage)) : undefined} t={t} />
        </div>
      </div>
    </details>
  );
}
