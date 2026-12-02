import {
  detectSiteImageMime,
  SITE_MEDIA_MAX_SOURCE_BYTES,
  SITE_MEDIA_MAX_UPLOAD_BYTES,
} from "@/lib/site-content";

export type PendingImage = { blob: Blob; preview: string; uploadedName?: string };
export type PendingImages = Map<string, PendingImage>;
export type SiteContentTranslate = (text: string) => string;

export async function prepareSiteImage(file: File, maxDimension: number, t: SiteContentTranslate): Promise<Blob> {
  if (file.size > SITE_MEDIA_MAX_SOURCE_BYTES) throw new Error(t("Slika je veća od 5 MB."));
  if (!detectSiteImageMime(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) {
    throw new Error(t("Izaberi JPEG, PNG ili WebP sliku."));
  }

  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    try {
      await image.decode();
    } catch {
      throw new Error(t("Slika ne može da se otvori. Izaberi drugi fajl."));
    }
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width * height > 50_000_000) {
      throw new Error(t("Slika ima prevelike dimenzije. Izaberi manju sliku."));
    }

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("Smanjivanje slike trenutno nije dostupno."));

    let scale = Math.min(1, maxDimension / Math.max(width, height));
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.87, 0.74, 0.61]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
        if (!blob || blob.type !== "image/webp") {
          throw new Error(t("Smanjivanje slike trenutno nije dostupno."));
        }
        if (blob.size <= SITE_MEDIA_MAX_UPLOAD_BYTES) return blob;
      }
      scale *= 0.75;
    }

    throw new Error(t("Slika ne može da se smanji na 300 KB. Izaberi jednostavniju ili manju sliku."));
  } finally {
    URL.revokeObjectURL(source);
  }
}
