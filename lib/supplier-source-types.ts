/** Admin metadata only. Saved URLs and credentials never belong in this contract. */
export type SupplierSourceSettings = {
  supplier: string;
  label: string;
  kind: string;
  revision: string;
  enabled: boolean;
  urlConfigured: boolean;
  urlManaged: boolean;
  authConfigured: boolean;
  authManaged: boolean;
};

export const SUPPLIER_CATALOGS = [
  { id: "btm", label: "BTM" },
  { id: "dv", label: "Digital Vision" },
  { id: "msmobile", label: "MS Mobile" },
  { id: "trig", label: "3G" },
] as const;

export type SupplierCatalog = typeof SUPPLIER_CATALOGS[number]["id"];
