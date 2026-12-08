/** Product slugs include the original supplier SKU, which may span path segments. */
export function productHref(slug: string): string {
  return "/proizvod/" + slug.split("/").map(encodeURIComponent).join("/");
}
