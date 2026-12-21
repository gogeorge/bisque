import { useEffect, useRef, useState } from "react";
import type { CodeDraft } from "@bisquejs/spec";
import { createSurface, loadTurbo, TurboInstance, type Surface, type TurboEnv, type TurboFailure, type TurboStats } from "@bisquejs/turbo";
import { useBisque } from "./provider";
import { codeHost, isBlocked } from "./turbo-host";
import { t } from "./i18n";

export type TurboViewProps = {
  draft: CodeDraft;
  /** null for a proposal preview: writes and navigation do nothing until Apply. */
  artifactId: string | null;
  context: Record<string, unknown>;
  /** Called once the preview has settled (first draw or first failure), with shape-only stats for diagnostics. */
  onSettled?: (stats: TurboStats) => void;
};

const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Runs a code artifact (Bisque Turbo) and draws it in a contained shadow
 * root. Queries go through the host's validator and executor; writes go
 * through the host's intent runner and confirm, as the artifact itself, and
 * only after a real click; navigation through the host's declared
 * navigations. Nothing else is reachable from the code.
 */
export function TurboView({ draft, artifactId, context, onSettled }: TurboViewProps) {
  const b = useBisque();
  const hostRef = useRef<HTMLDivElement>(null);
  const instRef = useRef<TurboInstance | null>(null);
  const [failure, setFailure] = useState<TurboFailure | null>(null);
  const [dropped, setDropped] = useState(0);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  // Timers pause while the artifact is off screen or the tab is hidden.
  const [visible, setVisible] = useState(true);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;

  const env = (): TurboEnv => ({ context, locale: b.locale, today: b.today ?? todayIso(), preview: artifactId === null, theme: b.theme, visible });
  const envRef = useRef(env);
  envRef.current = env;
  // The latest host functions, read at call time, so a re-render never restarts the code.
  const bRef = useRef(b);
  bRef.current = b;

  const role = b.identity().role;
  const title = draft.title[b.locale] ?? draft.title[b.manifest.defaultLocale];
  // biome-ignore lint/correctness/useExhaustiveDependencies: the code restarts only when the code, its declarations, the artifact, the contract or the role change; context, data and theme are passed in without a restart below.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let live = true;
    let surface: Surface | null = null;
    let settled = false;
    const settle = (inst: TurboInstance) => {
      if (settled) return;
      settled = true;
      settledRef.current?.({ ...inst.stats });
    };
    setFailure(null);
    setReady(false);
    setBlocked(false);
    surface = createSurface(el, (e) => instRef.current?.dispatch(e.handler, e.event, e.payload, e.trusted));
    const host = codeHost({ draft, artifactId, title, b: () => bRef.current, surface: () => surface });
    Promise.all([loadTurbo(), artifactId ? b.memory.load(artifactId).catch(() => undefined) : undefined, isBlocked(b.turboPolicy, artifactId, draft.source)]).then(
      ([mod, store, off]) => {
        if (!live) return;
        if (off) {
          setBlocked(true);
          return;
        }
        const inst: TurboInstance = new TurboInstance(mod, {
          host,
          env: { ...envRef.current(), ...(store ? { store } : {}) },
          icons: b.turboPolicy.icons,
          off: b.featuresOff,
          onDraw: (d) => {
            if (!live) return;
            surface?.draw(d.tree, d.css);
            setReady(true);
            setDropped(d.dropped);
            // The first draw is the initial state; wait for load's to settle diagnostics, or a moment if there is no load.
            if (inst.stats.draws > 1) settle(inst);
            else setTimeout(() => live && settle(inst), 1500);
          },
          onError: (f) => {
            if (!live) return;
            setFailure(f);
            settle(inst);
          },
        });
        instRef.current = inst;
        inst.start(draft.source);
      },
      (e) => live && setFailure({ phase: "compile", name: "Error", message: e instanceof Error ? e.message : String(e), fatal: true }),
    );
    return () => {
      live = false;
      instRef.current?.dispose();
      instRef.current = null;
      surface?.destroy();
    };
  }, [draft.source, JSON.stringify(draft.manifest), artifactId, b.manifest, role, b.executor, b.turboPolicy]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let onScreen = true;
    const update = () => setVisible(onScreen && globalThis.document?.visibilityState !== "hidden");
    const io =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((es) => {
            onScreen = es.some((e) => e.isIntersecting);
            update();
          })
        : null;
    io?.observe(el);
    globalThis.document?.addEventListener("visibilitychange", update);
    return () => {
      io?.disconnect();
      globalThis.document?.removeEventListener("visibilitychange", update);
    };
  }, []);

  // Context, locale and theme pass in without a restart; context changes run load again.
  const envKey = JSON.stringify(env());
  // biome-ignore lint/correctness/useExhaustiveDependencies: envKey is the env's value.
  useEffect(() => {
    instRef.current?.setEnv(envRef.current());
  }, [envKey]);
  // The host's data changed (issue I9).
  useEffect(() => {
    if (b.dataVersion) instRef.current?.reload();
  }, [b.dataVersion]);

  return (
    <div data-bisque-turbo="">
      {blocked && <p className="bq-muted bq-small">{t(b.locale, "turboBlocked")}</p>}
      {!ready && !failure && !blocked && <p className="bq-muted bq-small">{t(b.locale, "turboLoading")}</p>}
      {failure && (
        <p className="bq-error" role="alert">
          {t(b.locale, "turboFailed")}: {failure.name}
          {failure.line ? ` (line ${failure.line})` : ""}
          {failure.message ? ` · ${failure.message}` : ""}
        </p>
      )}
      <div ref={hostRef} className="bq-turbo-host" />
      {dropped > 0 && artifactId === null && <p className="bq-muted bq-small">{t(b.locale, "turboDropped")}.</p>}
    </div>
  );
}
