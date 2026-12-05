import { useEffect } from "react";
import { PRODUCT } from "@bisquejs/core";

export function usePageTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${PRODUCT.name}` : PRODUCT.name;
  }, [title]);
}
