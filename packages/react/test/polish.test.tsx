import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Spec } from "@bisque/spec";
import { XYChart } from "../src";
import { argLabel } from "../src/chrome";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("confirm headings", () => {
  it("read as words when the host gave no label", () => {
    expect(["dateFrom", "date_to", "productIds", "name"].map(argLabel)).toEqual(["date from", "date to", "product ids", "name"]);
  });
});

describe("charts at their container's width", () => {
  const spec = {
    component: "bar",
    title: { en: "Pieces" },
    data: { scan: "sales", limit: 10 },
    encode: { x: "name", y: "n", horizontal: true },
  } as unknown as Spec;
  const rows = [
    { name: "Bomboane fondante 250g", n: 1800 },
    { name: "Halva 250g", n: 846 },
  ];
  const props = { spec, rows, columns: {}, locale: "en", defaultLocale: "en", palette: ["#2f7d4f"] } as unknown as Parameters<typeof XYChart>[0];

  it("draw at 680 when they cannot measure, as before", () => {
    const { container } = render(<XYChart {...props} />);
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 680 68");
  });

  it("draw at a phone's width, so text keeps its size, and shorten long names to fit", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 330 } as DOMRect);
    const { container } = render(<XYChart {...props} />);
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 330 68");
    const label = [...container.querySelectorAll("text")].map((x) => x.textContent).find((x) => x?.startsWith("Bomboane"));
    expect(label).toBe("Bomboane fondan…");
  });
});
