"use client";

import HomeShowcase from "@/components/home-showcase";
import Storefront, { HomeCategoryMenu, ProductCard } from "@/components/storefront";

export default function HomeStorefront() {
  return (
    <Storefront path={[]}>
      <HomeShowcase
        categoryMenu={<HomeCategoryMenu />}
        renderProduct={(product) => <ProductCard product={product} />}
      />
    </Storefront>
  );
}
