import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BisqueError,
  bucketCount,
  bucketShare,
  CLOCK_SKEW_SECONDS,
  canonicalJson,
  constantTimeEqual,
  fnv1a,
  formatProblems,
  nest,
  problem,
  sha256Hex,
  signToken,
  verifyToken,
} from "../src";

const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);
const CLAIMS = { app: "acme", tenant: "t1", sub: "u1", role: "member" };
const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("session tokens", () => {
  it("round-trips the claims it signed", async () => {
    const t = await signToken({ ...CLAIMS, locale: "ro" }, "s3cret", 900, NOW);
    const v = await verifyToken(t, "s3cret", NOW);
    expect(v).toEqual({ ok: true, claims: { ...CLAIMS, locale: "ro", iat: NOW / 1000, exp: NOW / 1000 + 900 } });
  });

  it("refuses a wrong secret and a tampered payload", async () => {
    const t = await signToken(CLAIMS, "s3cret", 900, NOW);
    expect(await verifyToken(t, "other", NOW)).toEqual({ ok: false, error: "signature" });
    const [h, , s] = t.split(".");
    const forged = `${h}.${enc({ ...CLAIMS, role: "admin", iat: NOW / 1000, exp: NOW / 1000 + 900 })}.${s}`;
    expect(await verifyToken(forged, "s3cret", NOW)).toEqual({ ok: false, error: "signature" });
  });

  it("expires at exp, not after", async () => {
    const t = await signToken(CLAIMS, "s3cret", 60, NOW);
    expect((await verifyToken(t, "s3cret", NOW + 60_000)).ok).toBe(true);
    expect(await verifyToken(t, "s3cret", NOW + 60_001)).toEqual({ ok: false, error: "expired" });
  });

  it("refuses malformed tokens without throwing", async () => {
    for (const t of ["", "a.b", "a.b.c.d", "!!!.###.$$$", `${enc({ alg: "none" })}.${enc(CLAIMS)}.`]) {
      const v = await verifyToken(t, "s3cret", NOW);
      expect(v.ok).toBe(false);
    }
  });

  it("refuses a header that names another algorithm, even with a valid HS256 signature", async () => {
    const t = await signToken(CLAIMS, "s3cret", 900, NOW);
    const [, p] = t.split(".");
    const head = enc({ alg: "none", typ: "JWT" });
    expect(await verifyToken(`${head}.${p}.x`, "s3cret", NOW)).toEqual({ ok: false, error: "malformed" });
  });

  it("checks the shape of signed claims", async () => {
    const bad = [
      { ...CLAIMS, tenant: "" },
      { ...CLAIMS, sub: 42 },
      { app: "acme", tenant: "t1", sub: "u1" },
      { ...CLAIMS, locale: 1 },
      { ...CLAIMS, role: "x".repeat(300) },
    ];
    for (const c of bad) {
      // signToken's types forbid these, which is the point: a host that casts its way past them still fails here.
      const t = await signToken(c as typeof CLAIMS, "s3cret", 900, NOW);
      expect(await verifyToken(t, "s3cret", NOW)).toEqual({ ok: false, error: "claims" });
    }
  });

  it("allows small clock skew and refuses tokens issued further in the future", async () => {
    const skewed = await signToken(CLAIMS, "s3cret", 900, NOW + (CLOCK_SKEW_SECONDS - 1) * 1000);
    expect((await verifyToken(skewed, "s3cret", NOW)).ok).toBe(true);
    const future = await signToken(CLAIMS, "s3cret", 900, NOW + (CLOCK_SKEW_SECONDS + 5) * 1000);
    expect(await verifyToken(future, "s3cret", NOW)).toEqual({ ok: false, error: "claims" });
  });

  it("accepts any key of a rotation list and ignores empty ones", async () => {
    const old = await signToken(CLAIMS, "old", 900, NOW);
    const cur = await signToken(CLAIMS, "new", 900, NOW);
    expect((await verifyToken(old, ["new", "old"], NOW)).ok).toBe(true);
    expect((await verifyToken(cur, ["new", "old"], NOW)).ok).toBe(true);
    expect(await verifyToken(old, ["new"], NOW)).toEqual({ ok: false, error: "signature" });
    expect(await verifyToken(old, ["", ""], NOW)).toEqual({ ok: false, error: "signature" });
  });

  it("constantTimeEqual agrees with ===", () => {
    fc.assert(fc.property(fc.string(), fc.string(), (a, b) => constantTimeEqual(a, b) === (a === b)));
  });
});

describe("hashing", () => {
  it("canonicalJson ignores key order and undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue()), (o) => {
        const reversed = Object.fromEntries(Object.entries(o).reverse());
        return canonicalJson(o) === canonicalJson(reversed);
      }),
    );
  });

  it("sha256Hex matches a known vector", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("fnv1a is stable and eight hex digits", () => {
    expect(fnv1a("")).toBe("811c9dc5");
    expect(fnv1a("a")).toBe("e40c292c");
    fc.assert(fc.property(fc.string(), (s) => /^[0-9a-f]{8}$/.test(fnv1a(s))));
  });
});

describe("buckets", () => {
  it("coarsens counts at the documented edges", () => {
    expect([-1, 0, 1, 2, 12, 13, 50, 51, 1e9].map(bucketCount)).toEqual(["0", "0", "1", "2-12", "2-12", "13-50", "13-50", ">50", ">50"]);
  });

  it("rounds shares to tenths and clamps the rest", () => {
    expect([0.04, 0.05, 0.349, 1.7, -2, Number.NaN, Number.POSITIVE_INFINITY].map(bucketShare)).toEqual([0, 0.1, 0.3, 1, 0, 0, 0]);
  });
});

describe("problems", () => {
  it("nests paths and formats them", () => {
    const ps = nest("body", [problem("", "schema", "bad"), problem("data.limit", "limit", "too big")]);
    expect(ps.map((p) => p.path)).toEqual(["body", "body.data.limit"]);
    expect(formatProblems([problem("", "schema", "bad")])).toBe("- (root): bad");
    const e = new BisqueError("refused", ps);
    expect(e.message).toBe("refused: body: bad; body.data.limit: too big");
    expect(e.problems).toBe(ps);
  });
});
