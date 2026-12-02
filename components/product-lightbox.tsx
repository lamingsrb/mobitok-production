"use client";

/*
 * Prikaz fotografija artikla preko cele strane (feedback 30.11.2026, video 1):
 * klik na fotografiju zatamni stranu i uveca fotografiju na sredinu, strelice
 * listaju sve fotografije artikla, X ili klik u prazno (tamno) polje vraca na
 * artikal. Klik ili dodir na fotografiju uvecava 2x; na telefonu se uvecava i
 * prstima, a uvecana fotografija se pomera prevlacenjem (na racunaru misem).
 *
 * Roditelj drzi indeks (isti kao galerija na stranici), pa posle zatvaranja
 * stranica pokazuje poslednju pregledanu fotografiju.
 */

import "./product-lightbox.css";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, ImageOff, LoaderCircle, X, ZoomIn, ZoomOut } from "lucide-react";

export type ProductLightboxProps = {
  /** Sve fotografije artikla, istim redom kao galerija na stranici. */
  images: readonly string[];
  /** Fotografija koja se prikazuje; isti indeks koristi galerija na stranici. */
  index: number;
  open: boolean;
  /** Naziv artikla: natpis ispod fotografije i naziv dijaloga za citace ekrana. */
  title: string;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Prevod natpisa (useT iz prodavnice). Bez njega ostaje srpski tekst. */
  t?: (tekst: string) => string;
};

type Point = { x: number; y: number };
type View = { scale: number; x: number; y: number };
type Size = { w: number; h: number };
type ImageState = Size | "error";
/** Prozor i okvir za fotografiju u koordinatama ekrana (cx/cy je sredina okvira). */
type Box = { vw: number; vh: number; cx: number; cy: number; fw: number; fh: number };
/** Isto, uz osnovnu (neuvecanu) velicinu fotografije. */
type Layout = { vw: number; vh: number; cx: number; cy: number; bw: number; bh: number };
type Region = "image" | "backdrop";
type Press = {
  id: number;
  type: string;
  region: Region;
  start: Point;
  time: number;
  view: View;
  moved: boolean;
  axis: "x" | "y" | null;
};
type Pinch = { distance: number; middle: Point; view: View };
type Tap = { region: Region; point: Point; type: string; time: number };

const ZOOM = 2;
const MAX_SCALE = 4;
// Fotografije dobavljaca su cesto 500 px; mala fotografija se razvlaci najvise dvostruko.
const MAX_UPSCALE = 2;
const DOUBLE_TAP_MS = 350;
const TOUCH_SLOP = 10;
const MOUSE_SLOP = 5;
const SWIPE_DISTANCE = 60;
const IDLE: View = { scale: 1, x: 0, y: 0 };

// Dimenzije vec ucitanih fotografija, da ponovno otvaranje ne ceka onLoad.
const knownSizes = new Map<string, Size>();
// Drugi dodir brzog dvostrukog dodira po tamnom polju pada na stranicu i ne
// sme ponovo da otvori prikaz.
let closedAt = -Infinity;

const subscribeNothing = () => () => {};
const keepText = (tekst: string) => tekst;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const distanceOf = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middleOf = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Pomak duz jedne ose: veca fotografija uvek pokriva prozor, manja ostaje cela vidljiva. */
function clampAxis(value: number, viewport: number, center: number, size: number) {
  const a = viewport - center - size / 2;
  const b = size / 2 - center;
  return clamp(value, Math.min(a, b), Math.max(a, b));
}

/** Mis vodi uvecanu fotografiju: kod ivice prozora vidi se ista ivica fotografije. */
function followAxis(pointer: number, viewport: number, center: number, size: number) {
  if (size <= viewport) return clampAxis(0, viewport, center, size);
  const edge = viewport * 0.12;
  const share = clamp((pointer - edge) / Math.max(1, viewport - 2 * edge), 0, 1);
  const first = size / 2 - center;
  const last = viewport - center - size / 2;
  return first + (last - first) * share;
}

function clampView(view: View, layout: Layout): View {
  const scale = clamp(view.scale, 1, MAX_SCALE);
  return {
    scale,
    x: clampAxis(view.x, layout.vw, layout.cx, layout.bw * scale),
    y: clampAxis(view.y, layout.vh, layout.cy, layout.bh * scale),
  };
}

/** Uvecanje oko tacke: deo fotografije ispod prsta ili kursora ostaje na mestu. */
function zoomAround(view: View, scale: number, point: Point, layout: Layout): View {
  const k = scale / view.scale;
  return clampView(
    {
      scale,
      x: point.x - layout.cx - k * (point.x - layout.cx - view.x),
      y: point.y - layout.cy - k * (point.y - layout.cy - view.y),
    },
    layout,
  );
}

function followView(point: Point, scale: number, layout: Layout): View {
  return {
    scale,
    x: followAxis(point.x, layout.vw, layout.cx, layout.bw * scale),
    y: followAxis(point.y, layout.vh, layout.cy, layout.bh * scale),
  };
}

export default function ProductLightbox(props: ProductLightboxProps) {
  // Portal postoji tek u pregledacu; na serveru i pri hidrataciji nema prikaza.
  const inBrowser = useSyncExternalStore(subscribeNothing, () => true, () => false);
  if (!props.open || !inBrowser || props.images.length === 0) return null;
  return createPortal(<LightboxDialog {...props} />, document.body);
}

/** Providno dugme preko glavne fotografije na stranici artikla; otvara prikaz. */
export function ProductLightboxTrigger({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="product-lightbox-trigger"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={(event) => {
        if (event.detail > 0 && performance.now() - closedAt < DOUBLE_TAP_MS) return;
        // Safari ne fokusira dugme na klik, a fokus se posle zatvaranja vraca ovde.
        event.currentTarget.focus({ preventScroll: true });
        onOpen();
      }}
    >
      <span className="product-lightbox-trigger__hint" aria-hidden="true">
        <ZoomIn size={17} />
      </span>
    </button>
  );
}

function LightboxDialog({ images, index, title, onIndexChange, onClose, t = keepText }: ProductLightboxProps) {
  const count = images.length;
  const current = Number.isFinite(index) ? ((Math.trunc(index) % count) + count) % count : 0;
  const src = images[current] ?? "";
  const captionId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Readonly<Record<string, ImageState>>>({});
  const [box, setBox] = useState<Box | null>(null);
  const [view, setView] = useState<View & { src: string }>(() => ({ ...IDLE, src }));
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const press = useRef<Press | null>(null);
  const pinch = useRef<Pinch | null>(null);
  const tap = useRef<Tap | null>(null);
  const lastToggle = useRef<{ time: number; point: Point } | null>(null);

  const state: ImageState | undefined = src ? (sizes[src] ?? knownSizes.get(src)) : "error";
  const natural = state && state !== "error" ? state : null;
  const fit =
    natural && box && box.fw > 0 && box.fh > 0
      ? Math.min(box.fw / natural.w, box.fh / natural.h, MAX_UPSCALE)
      : 0;
  const layout: Layout | null =
    natural && box && fit > 0
      ? { vw: box.vw, vh: box.vh, cx: box.cx, cy: box.cy, bw: natural.w * fit, bh: natural.h * fit }
      : null;
  const raw: View = view.src === src ? view : IDLE;
  const shown = layout && raw.scale > 1 ? clampView(raw, layout) : raw;
  const zoomed = shown.scale > 1.001;
  const prevSrc = count > 1 ? (images[(current - 1 + count) % count] ?? "") : "";
  const nextSrc = count > 1 ? (images[(current + 1) % count] ?? "") : "";

  const apply = (next: View) => setView({ ...next, src });
  const record = useCallback((url: string, value: ImageState) => {
    if (value !== "error") knownSizes.set(url, value);
    setSizes((prev) => (prev[url] ? prev : { ...prev, [url]: value }));
  }, []);
  // Promena fotografije uvek vraca celu (neuvecanu) fotografiju.
  const select = (next: number) => {
    if (next === current) return;
    setView({ ...IDLE, src: images[next] ?? "" });
    onIndexChange(next);
  };
  const go = (step: number) => select((current + step + count) % count);
  const toggleZoom = (point: Point | null, pointerType: string) => {
    if (!layout) return;
    if (zoomed) apply(IDLE);
    else if (!point) apply(clampView({ scale: ZOOM, x: 0, y: 0 }, layout));
    else if (pointerType === "mouse") apply(followView(point, ZOOM, layout));
    else apply(zoomAround(IDLE, ZOOM, point, layout));
  };
  const photoLabel = (n: number) =>
    t("Fotografija {n} od {ukupno}")
      .replace("{n}", () => String(n))
      .replace("{ukupno}", () => String(count));

  const trapFocus = (event: KeyboardEvent) => {
    const root = rootRef.current;
    if (!root) return;
    const items = Array.from(
      root.querySelectorAll<HTMLElement>("button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])"),
    ).filter((item) => item.getClientRects().length > 0);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = !!active && active !== root && root.contains(active);
    if (event.shiftKey ? !inside || active === first : !inside || active === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Tab") {
      trapFocus(event);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    switch (event.key) {
      case "Escape":
        // Prvi Escape vraca uvecanu fotografiju, drugi zatvara prikaz.
        event.preventDefault();
        if (zoomed) apply(IDLE);
        else onClose();
        return;
      case "ArrowLeft":
      case "ArrowRight":
        event.preventDefault();
        if (count > 1) go(event.key === "ArrowLeft" ? -1 : 1);
        else if (zoomed) apply(IDLE);
        return;
      case "Home":
      case "End":
        if (count < 2) return;
        event.preventDefault();
        select(event.key === "Home" ? 0 : count - 1);
        return;
    }
  });

  const onWheel = useEffectEvent((event: WheelEvent) => {
    const strip = stripRef.current;
    // Traka slicica se sama pomera; stranica iza je zakljucana.
    if (!event.ctrlKey && strip && event.target instanceof Node && strip.contains(event.target)) return;
    event.preventDefault();
    // Ctrl + tockic i stipanje na touchpadu uvecavaju oko kursora.
    if (!event.ctrlKey || !layout) return;
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const scale = clamp(shown.scale * clamp(Math.exp(-delta * 0.01), 0.8, 1.25), 1, MAX_SCALE);
    apply(scale < 1.02 ? IDLE : zoomAround(shown, scale, { x: event.clientX, y: event.clientY }, layout));
  });

  // Strana iza se ne pomera, ostatak strane je nedostupan (inert), a fokus ulazi
  // u prikaz i posle zatvaranja se vraca na element koji ga je otvorio.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const opener =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    const html = document.documentElement;
    const body = document.body;
    const scrollbar = window.innerWidth - html.clientWidth;
    const before = { overflow: html.style.overflow, padding: body.style.paddingRight };
    // Sirina trake za skrol se nadoknadjuje, pa se sadrzaj strane ne pomera.
    if (scrollbar > 0)
      body.style.paddingRight = `${(parseFloat(getComputedStyle(body).paddingRight) || 0) + scrollbar}px`;
    html.style.overflow = "hidden";
    const inerted: HTMLElement[] = [];
    for (const child of Array.from(body.children)) {
      if (child === root || !(child instanceof HTMLElement) || child.inert) continue;
      child.inert = true;
      inerted.push(child);
    }
    root.focus({ preventScroll: true });
    return () => {
      for (const child of inerted) child.inert = false;
      html.style.overflow = before.overflow;
      body.style.paddingRight = before.padding;
      closedAt = performance.now();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Okvir se meri pre iscrtavanja i posle svake promene velicine prozora.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    if (!root || !frame) return;
    const measure = () => {
      const rect = frame.getBoundingClientRect();
      // Velicina bez transformacije (animacija otvaranja), sredina iz polozaja.
      const next: Box = {
        vw: root.clientWidth,
        vh: root.clientHeight,
        cx: rect.left + rect.width / 2,
        cy: rect.top + rect.height / 2,
        fw: frame.clientWidth,
        fh: frame.clientHeight,
      };
      setBox((prev) =>
        prev &&
        prev.vw === next.vw &&
        prev.vh === next.vh &&
        prev.cx === next.cx &&
        prev.cy === next.cy &&
        prev.fw === next.fw &&
        prev.fh === next.fh
          ? prev
          : next,
      );
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    observer?.observe(frame);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const key = (event: KeyboardEvent) => onKeyDown(event);
    const wheel = (event: WheelEvent) => onWheel(event);
    // iOS: bez ovoga bi stipanje ili prevlacenje pomeralo i uvecavalo stranu iza.
    const touchMove = (event: TouchEvent) => {
      const strip = stripRef.current;
      if (strip && event.target instanceof Node && strip.contains(event.target) && event.touches.length === 1) return;
      if (event.cancelable) event.preventDefault();
    };
    const gesture = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", key);
    root.addEventListener("wheel", wheel, { passive: false });
    root.addEventListener("touchmove", touchMove, { passive: false });
    root.addEventListener("gesturestart", gesture);
    return () => {
      document.removeEventListener("keydown", key);
      root.removeEventListener("wheel", wheel);
      root.removeEventListener("touchmove", touchMove);
      root.removeEventListener("gesturestart", gesture);
    };
  }, []);

  // Susedne fotografije se ucitavaju unapred, pa listanje ne ceka mrezu.
  useEffect(() => {
    const pending: HTMLImageElement[] = [];
    for (const url of new Set([nextSrc, prevSrc])) {
      if (!url || knownSizes.has(url)) continue;
      const image = new Image();
      image.decoding = "async";
      image.onload = () => record(url, { w: image.naturalWidth || 1, h: image.naturalHeight || 1 });
      image.onerror = () => record(url, "error");
      image.src = url;
      pending.push(image);
    }
    return () => {
      for (const image of pending) {
        image.onload = null;
        image.onerror = null;
      }
    };
  }, [nextSrc, prevSrc, record]);

  // Aktivna slicica ostaje vidljiva u traci.
  useEffect(() => {
    const strip = stripRef.current;
    const thumb = strip?.children.item(current);
    if (!strip || !(thumb instanceof HTMLElement) || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollTo({
      left: thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [current]);

  const regionOf = (target: EventTarget | null): Region | null => {
    if (!(target instanceof Element)) return "backdrop";
    if (target.closest("[data-plb-ui]")) return null;
    return target.closest("[data-plb-image]") ? "image" : "backdrop";
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    tap.current = null;
    if (event.isPrimary) pointers.current.clear();
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const region = regionOf(event.target);
    if (!region) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    if (event.pointerType !== "mouse" && pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      pinch.current = { distance: Math.max(1, distanceOf(a, b)), middle: middleOf(a, b), view: shown };
      press.current = null;
      setDragging(true);
      return;
    }
    if (pointers.current.size > 1) return;
    pinch.current = null;
    press.current = {
      id: event.pointerId,
      type: event.pointerType,
      region,
      start: point,
      time: event.timeStamp,
      view: shown,
      moved: false,
      axis: null,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = { x: event.clientX, y: event.clientY };
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, point);
    const twoFingers = pinch.current;
    if (twoFingers) {
      if (!layout || pointers.current.size < 2) return;
      const [a, b] = Array.from(pointers.current.values());
      const scale = clamp((twoFingers.view.scale * distanceOf(a, b)) / twoFingers.distance, 1, MAX_SCALE);
      const middle = middleOf(a, b);
      const k = scale / twoFingers.view.scale;
      apply(
        clampView(
          {
            scale,
            x: middle.x - layout.cx - k * (twoFingers.middle.x - layout.cx - twoFingers.view.x),
            y: middle.y - layout.cy - k * (twoFingers.middle.y - layout.cy - twoFingers.view.y),
          },
          layout,
        ),
      );
      return;
    }
    const held = press.current;
    if (event.pointerType === "mouse") {
      if (held && held.id === event.pointerId && distanceOf(point, held.start) > MOUSE_SLOP) held.moved = true;
      if (zoomed && layout) apply(followView(point, shown.scale, layout));
      return;
    }
    if (!held || held.id !== event.pointerId) return;
    const dx = point.x - held.start.x;
    const dy = point.y - held.start.y;
    if (!held.moved) {
      if (Math.hypot(dx, dy) <= TOUCH_SLOP) return;
      held.moved = true;
      held.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      setDragging(true);
    }
    if (held.view.scale > 1.001) {
      if (layout) apply(clampView({ scale: held.view.scale, x: held.view.x + dx, y: held.view.y + dy }, layout));
    } else if (held.axis === "x" && count > 1) {
      // Neuvecana fotografija prati prst; posle pustanja ide sledeca ili se vraca.
      apply({ scale: 1, x: dx, y: 0 });
    }
  };

  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    pointers.current.delete(event.pointerId);
    if (pinch.current) {
      if (pointers.current.size >= 2) return;
      pinch.current = null;
      const settled = shown.scale < 1.05 ? IDLE : shown;
      if (settled === IDLE) apply(IDLE);
      const rest = Array.from(pointers.current.entries())[0];
      if (rest) {
        // Prst koji ostane posle stipanja samo pomera fotografiju, bez listanja.
        press.current = {
          id: rest[0],
          type: event.pointerType,
          region: "image",
          start: rest[1],
          time: event.timeStamp,
          view: settled,
          moved: true,
          axis: null,
        };
      } else {
        setDragging(false);
      }
      return;
    }
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    press.current = null;
    setDragging(false);
    const swiping = held.moved && held.type !== "mouse" && held.view.scale <= 1.001 && held.axis === "x" && count > 1;
    if (cancelled) {
      if (swiping) apply(IDLE);
      return;
    }
    if (!held.moved) {
      // Odluka pada tek na click, posle koga vise nema dogadjaja koji bi
      // stigao do strane ispod zatvorenog prikaza.
      tap.current = { region: held.region, point: { x: event.clientX, y: event.clientY }, type: held.type, time: event.timeStamp };
      return;
    }
    if (!swiping) return;
    const dx = event.clientX - held.start.x;
    const speed = Math.abs(dx) / Math.max(1, event.timeStamp - held.time);
    if (Math.abs(dx) >= SWIPE_DISTANCE || (Math.abs(dx) >= 24 && speed > 0.45)) go(dx < 0 ? 1 : -1);
    else apply(IDLE);
  };

  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const done = tap.current;
    tap.current = null;
    if (!done || event.detail === 0 || event.timeStamp - done.time > 1000) return;
    // Dvostruki dodir je jedno uvecanje (ili vracanje), a ne dva, i ne zatvara prikaz.
    const last = lastToggle.current;
    if (last && done.time - last.time < DOUBLE_TAP_MS && distanceOf(last.point, done.point) < 40) return;
    if (done.region === "backdrop") {
      onClose();
      return;
    }
    if (!layout) return;
    lastToggle.current = { time: done.time, point: done.point };
    toggleZoom(done.point, done.type);
  };

  return (
    <div
      ref={rootRef}
      className={"product-lightbox" + (dragging ? " is-dragging" : "") + (zoomed ? " is-zoomed" : "")}
      role="dialog"
      aria-modal="true"
      aria-labelledby={captionId}
      tabIndex={-1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finishPointer(event, false)}
      onPointerCancel={(event) => finishPointer(event, true)}
      onClick={onClick}
    >
      <div className="product-lightbox__backdrop" aria-hidden="true" />
      <div className="product-lightbox__bar">
        {count > 1 ? (
          <span className="product-lightbox__counter" data-plb-ui="" aria-hidden="true">
            {current + 1} / {count}
          </span>
        ) : (
          <span aria-hidden="true" />
        )}
        <div className="product-lightbox__actions">
          <button
            type="button"
            className="product-lightbox__button"
            data-plb-ui=""
            aria-label={t("Uvećaj fotografiju")}
            aria-pressed={zoomed}
            aria-disabled={!layout}
            onClick={() => toggleZoom(null, "")}
          >
            {zoomed ? <ZoomOut size={22} aria-hidden="true" /> : <ZoomIn size={22} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="product-lightbox__button"
            data-plb-ui=""
            aria-label={t("Zatvori")}
            onClick={onClose}
          >
            <X size={24} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="product-lightbox__stage">
        <div ref={frameRef} className="product-lightbox__frame">
          {state === "error" ? (
            <div className="product-lightbox__error" data-plb-ui="" role="status">
              <ImageOff size={34} strokeWidth={1.5} aria-hidden="true" />
              <p>{t("Fotografija trenutno nije dostupna.")}</p>
            </div>
          ) : (
            <>
              {!state && (
                <span className="product-lightbox__status" data-plb-ui="" role="status">
                  <LoaderCircle size={28} aria-hidden="true" />
                  <span className="product-lightbox__sr">{t("Učitavamo fotografiju…")}</span>
                </span>
              )}
              <img
                key={src}
                data-plb-image=""
                className={"product-lightbox__image" + (layout ? "" : " is-pending") + (zoomed ? " is-zoomed" : "")}
                src={src}
                alt={count > 1 ? title + " — " + photoLabel(current + 1) : title}
                decoding="async"
                draggable={false}
                style={
                  layout
                    ? {
                        width: layout.bw,
                        height: layout.bh,
                        transform: `translate3d(${shown.x}px, ${shown.y}px, 0) scale(${shown.scale})`,
                      }
                    : undefined
                }
                onLoad={(event) =>
                  record(src, { w: event.currentTarget.naturalWidth || 1, h: event.currentTarget.naturalHeight || 1 })
                }
                onError={() => record(src, "error")}
              />
            </>
          )}
        </div>
        {count > 1 && (
          <>
            <button
              type="button"
              className="product-lightbox__nav is-prev"
              data-plb-ui=""
              aria-label={t("Prethodna fotografija")}
              onClick={() => go(-1)}
            >
              <ChevronLeft size={28} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="product-lightbox__nav is-next"
              data-plb-ui=""
              aria-label={t("Sledeća fotografija")}
              onClick={() => go(1)}
            >
              <ChevronRight size={28} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <div className="product-lightbox__bottom">
        <p id={captionId} className="product-lightbox__caption" data-plb-ui="">
          {title}
        </p>
        {count > 1 && (
          <div ref={stripRef} className="product-lightbox__thumbs" data-plb-ui="">
            {images.map((url, i) => (
              <button
                key={url + "|" + i}
                type="button"
                className="product-lightbox__thumb"
                aria-label={t("Prikaži fotografiju") + " " + (i + 1)}
                aria-current={i === current ? "true" : undefined}
                onClick={() => select(i)}
              >
                {url && sizes[url] !== "error" ? (
                  <img
                    src={url}
                    alt=""
                    decoding="async"
                    draggable={false}
                    onLoad={(event) =>
                      record(url, { w: event.currentTarget.naturalWidth || 1, h: event.currentTarget.naturalHeight || 1 })
                    }
                    onError={() => record(url, "error")}
                  />
                ) : (
                  <ImageOff size={20} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="product-lightbox__sr" aria-live="polite" aria-atomic="true">
        {count > 1 ? photoLabel(current + 1) : ""}
      </p>
    </div>
  );
}
