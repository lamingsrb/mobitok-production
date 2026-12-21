import Storefront from "@/components/storefront";
import "./blog.css";

export default function BlogLayout({ children }: {children: React.ReactNode}) {
  return <Storefront path={["blog"]}><div className="page-width mt-blog">{children}</div></Storefront>;
}
