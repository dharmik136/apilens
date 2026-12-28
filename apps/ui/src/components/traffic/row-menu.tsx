"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, createContext, useCallback, useContext, useEffect, useId, useRef, useState, useTransition } from "react";
import { loadEndpointSettings, saveEndpointSettings } from "@/app/project/[project]/traffic/endpoint-settings-actions";
import { QUICK_EXPECTED, isExpected, settingsBody, settingsError, thresholdText, toggleExpected, withThreshold } from "@/lib/endpoint-settings";
import type { EndpointSettings, NamedApp, PutEndpointSettingsRequest } from "@/lib/identity";
import { useCan } from "@/lib/permissions";
import { Icon } from "../icons";
import { PopMenu } from "../pop-menu";
import { Tip } from "../explore/tip";
import { trafficHref } from "@/lib/traffic";
import { EndpointSettingsDialog } from "./endpoint-settings";
import "./endpoint-settings.css";

type Said = { text: string; /** Where an endpoint now left out of the metrics can be included again. */ back?: string };
type Scope = { project: string; apps: NamedApp[]; announce: (said: Said) => void };

const RowMenuScope = createContext<Scope | null>(null);

/**
 * Wraps the endpoints whose rows carry an {@link EndpointRowMenu} (#600): the project and its apps
 * (settings are per app), and the one status line the menus report a save on. A save reads the page
 * again, so an endpoint excluded from metrics leaves the table, and the line links to where to
 * include it again: Traffic narrowed to it, which offers its settings when it has no row.
 */
export function EndpointRowMenus({ project, apps, children }: { project: string; apps: NamedApp[]; children: ReactNode }) {
  const [said, setSaid] = useState<Said | null>(null);
  return (
    <RowMenuScope.Provider value={{ project, apps, announce: setSaid }}>
      {children}
      <div className="ah-pop ep-said" hidden={!said}>
        <p role="status">
          {said?.text}
          {said?.back ? (
            <>
              {" "}
              <a className="cp-link" href={said.back}>
                Include it again
              </a>
            </>
          ) : null}
        </p>
        <button type="button" className="exa-btn" aria-label="Dismiss" onClick={() => setSaid(null)}>
          <Icon name="x" />
        </button>
      </div>
    </RowMenuScope.Provider>
  );
}

/**
 * The settings menu of one endpoint (#600), a button on its row shown on hover or focus: mark 404 as
 * expected, set the response time threshold (in a small form in place of the menu), exclude the
 * endpoint from metrics, or open all its settings, for one app of the project. It reads the settings
 * when it opens and saves each change at once. Holders of `capture.manage` change them; everyone
 * else sees them with the items disabled and the reason. `named` shows the button with its name, off
 * a row.
 */
export function EndpointRowMenu({ method, path, appId: rowApp, named = false }: { method: string; path: string; /** The app serving the row (#976); its settings open first. */ appId?: string; named?: boolean }) {
  const scope = useContext(RowMenuScope);
  if (!scope) throw new Error("EndpointRowMenu must render inside <EndpointRowMenus>");
  const { project, apps, announce } = scope;
  const manage = useCan("capture.manage").allowed;
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "threshold">("menu");
  const [appId, setAppId] = useState(apps.find((a) => a.id === rowApp)?.id ?? apps[0]?.id ?? "");
  const [settings, setSettings] = useState<EndpointSettings | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const [threshold, setThreshold] = useState("");
  const [thresholdErr, setThresholdErr] = useState<string | null>(null);
  const [loading, startLoad] = useTransition();
  const [saving, startSave] = useTransition();
  /** The app whose settings were asked for last: an earlier answer must not land under it. */
  const asked = useRef("");
  const ids = { menu: useId(), threshold: useId(), hint: useId(), err: useId() };
  const ep = `${method.toUpperCase()} ${path}`;
  const app = apps.find((a) => a.id === appId) ?? apps[0];

  const close = useCallback(() => {
    setOpen(false);
    setView("menu");
  }, []);

  const load = (id: string) => {
    asked.current = id;
    setSettings(null);
    setFailure(null);
    startLoad(async () => {
      const result = await loadEndpointSettings(project, id, method, path);
      if (asked.current !== id) return;
      if (result.ok) setSettings(result.settings);
      else setFailure(result.error);
    });
  };

  const toggle = () => {
    if (open) return close();
    setView("menu");
    setOpen(true);
    load(appId);
  };

  // Keyboard users land on the first item once the settings are in, and in the field of the form.
  useEffect(() => {
    if (!open || loading) return;
    const frame = requestAnimationFrame(() => {
      const root = document.getElementById(ids.menu);
      const first = view === "threshold" ? root?.querySelector<HTMLElement>("input") : root?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])');
      first?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, loading, view, settings, ids.menu]);

  /** Says what was saved and reads the page again; an endpoint now excluded gets its way back. */
  const done = (text: string, id: string, s: EndpointSettings) => {
    announce({ text, back: s.excluded ? trafficHref(project, { range: "24h", env: "", app: apps.length > 1 ? id : "", method: method.toUpperCase(), path }) : undefined });
    router.refresh();
  };

  const save = (body: PutEndpointSettingsRequest, said: string) => {
    if (!manage || !app) return;
    setFailure(null);
    startSave(async () => {
      const result = await saveEndpointSettings(project, app.id, method, path, body);
      if (!result.ok) {
        if (view === "threshold") setThresholdErr(result.error);
        else setFailure(result.error);
        return;
      }
      setSettings(result.settings);
      close();
      trigger.current?.focus();
      done(said, app.id, result.settings);
    });
  };

  const onThreshold = (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    const next = withThreshold(settings, threshold);
    if (!next.ok) {
      setThresholdErr(next.error);
      return;
    }
    setThresholdErr(null);
    const ms = next.settings.latency_threshold_ms;
    save(next.settings, ms === null ? `${ep} uses the app’s response time threshold again.` : `${ep} counts requests slower than ${thresholdText(ms)} as slow.`);
  };

  const inApp = apps.length > 1 && app ? ` in app ${app.name}` : "";
  const expected = settings ? isExpected(settings, QUICK_EXPECTED) : false;
  const disabled = !manage || !settings || saving;

  return (
    <>
      <Tip label="Settings: expected status codes, response time threshold, exclude from metrics">
        <button ref={trigger} type="button" className={named ? "ah-btn ah-btn--secondary ah-btn--sm" : `ep-rowmenu${open ? " is-open" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={`Settings for ${ep}`} onClick={toggle}>
          <Icon name="sliders" />
          {named ? `Settings for ${ep}` : null}
        </button>
      </Tip>
      <PopMenu open={open} onClose={close} triggerRef={trigger} label={view === "threshold" ? `Response time threshold for ${ep}` : `Settings for ${ep}`} align="end" role={view === "threshold" ? "dialog" : "menu"} id={ids.menu}>
        {view === "threshold" && settings ? (
          <form className="ep-rowmenu__form" onSubmit={onThreshold} noValidate>
            <label htmlFor={ids.threshold}>Response time threshold (ms)</label>
            <input
              id={ids.threshold}
              className="ah-field ah-field--mono"
              inputMode="numeric"
              autoComplete="off"
              placeholder="App default"
              value={threshold}
              disabled={saving}
              aria-invalid={thresholdErr ? true : undefined}
              aria-describedby={`${ids.hint}${thresholdErr ? ` ${ids.err}` : ""}`}
              onChange={(e) => setThreshold(e.target.value)}
            />
            <p id={ids.hint} className="ep-hint">
              How fast this endpoint{inApp} should answer. Requests within it count as fast, up to 4× it as OK, slower (or a 5xx) as too slow: that's its Apdex score. Leave empty to use the app's (500 ms unless changed).
            </p>
            {thresholdErr ? (
              <p id={ids.err} className="ep-err" role="alert">
                {thresholdErr}
              </p>
            ) : null}
            <div className="ep-rowmenu__actions">
              <button type="button" className="ah-btn ah-btn--ghost ah-btn--sm" onClick={() => setView("menu")}>
                Back
              </button>
              <button type="submit" className={`ah-btn ah-btn--primary ah-btn--sm${saving ? " is-loading" : ""}`} aria-disabled={saving || undefined}>
                Save threshold
              </button>
            </div>
          </form>
        ) : (
          <>
            {apps.length > 1 ? (
              <>
                <p className="menu-label">App</p>
                {apps.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={a.id === appId}
                    className="cp-sitem"
                    disabled={saving}
                    onClick={() => {
                      if (a.id === appId) return;
                      setAppId(a.id);
                      load(a.id);
                    }}
                  >
                    <span className="lb">{a.name}</span>
                    {a.id === appId ? (
                      <span className="sl">
                        <Icon name="check" />
                      </span>
                    ) : null}
                  </button>
                ))}
                <hr />
              </>
            ) : null}
            {manage ? null : <p className="ep-rowmenu__note">{settingsError("forbidden")}</p>}
            {loading ? (
              <p className="ep-rowmenu__note" role="status">
                Loading settings…
              </p>
            ) : null}
            {failure ? (
              <p className="ep-err ep-rowmenu__note" role="alert">
                {failure}
              </p>
            ) : null}
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={expected}
              className="cp-sitem"
              disabled={disabled}
              onClick={() =>
                settings &&
                save(
                  toggleExpected(settings, QUICK_EXPECTED),
                  expected ? `${ep} counts 404 responses as client errors again.` : `${ep} no longer counts 404 responses as client errors.`,
                )
              }
            >
              <span className="lb">Mark {QUICK_EXPECTED} as expected</span>
              {expected ? (
                <span className="sl">
                  <Icon name="check" />
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="dialog"
              className="cp-sitem"
              disabled={disabled}
              onClick={() => {
                if (!settings) return;
                setThreshold(settings.latency_threshold_ms === null ? "" : String(settings.latency_threshold_ms));
                setThresholdErr(null);
                setView("threshold");
              }}
            >
              <span className="lb">Response time threshold</span>
              <span className="ep-rowmenu__value">{settings ? thresholdText(settings.latency_threshold_ms) : null}</span>
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={settings?.excluded ?? false}
              className="cp-sitem"
              disabled={disabled}
              onClick={() =>
                settings &&
                save(
                  { ...settingsBody(settings), excluded: !settings.excluded },
                  settings.excluded ? `${ep} counts in metrics again.` : `${ep} is excluded from metrics. Its requests stay in Explore.`,
                )
              }
            >
              <span className="lb">Exclude from metrics</span>
              {settings?.excluded ? (
                <span className="sl">
                  <Icon name="check" />
                </span>
              ) : null}
            </button>
            <hr />
            <button
              type="button"
              role="menuitem"
              aria-haspopup="dialog"
              className="cp-sitem"
              disabled={!settings}
              onClick={() => {
                close();
                setDialog(true);
              }}
            >
              <span className="lb">All settings</span>
            </button>
          </>
        )}
      </PopMenu>
      {dialog && settings && app ? (
        <EndpointSettingsDialog
          project={project}
          endpoint={{ method: method.toUpperCase(), path }}
          apps={apps}
          app={app}
          settings={settings}
          returnFocus={trigger}
          onClose={() => setDialog(false)}
          onSaved={(said, a, s) => {
            setDialog(false);
            setAppId(a.id);
            done(said, a.id, s);
          }}
        />
      ) : null}
    </>
  );
}
