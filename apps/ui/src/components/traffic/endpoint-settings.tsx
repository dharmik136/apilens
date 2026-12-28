"use client";

import { type FormEvent, type RefObject, useId, useRef, useState, useTransition } from "react";
import { loadEndpointSettings, saveEndpointSettings } from "@/app/project/[project]/traffic/endpoint-settings-actions";
import { type EndpointRef, type SettingsDraft, type SettingsErrors, checkSettingsDraft, settingsDraft } from "@/lib/endpoint-settings";
import type { EndpointSettings, NamedApp } from "@/lib/identity";
import { useCan } from "@/lib/permissions";
import { Dialog } from "../dialog";

/**
 * All of an endpoint's settings in one dialog (#593), opened from its row menu: its expected status
 * codes, response time threshold and exclusion for one app. Settings are per app, so the dialog
 * asks which (#976), opening on the row's and reading another's when it is picked. Holders of
 * `capture.manage` edit and save; everyone else sees the values read-only.
 */
export function EndpointSettingsDialog({
  project,
  endpoint,
  apps,
  app: initialApp,
  settings: initial,
  returnFocus,
  onClose,
  onSaved,
}: {
  project: string;
  endpoint: EndpointRef;
  apps: NamedApp[];
  app: NamedApp;
  settings: EndpointSettings;
  /** The row menu's button: the menu item that opened the dialog is gone when it closes. */
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** After a save, with what to say and whether the endpoint is now left out of the metrics. */
  onSaved: (said: string, app: NamedApp, settings: EndpointSettings) => void;
}) {
  const manage = useCan("capture.manage").allowed;
  const [appId, setAppId] = useState(initialApp.id);
  const [settings, setSettings] = useState<EndpointSettings | null>(initial);
  const [draft, setDraft] = useState<SettingsDraft>(() => settingsDraft(initial));
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [loading, startLoad] = useTransition();
  /** The app picked last: an earlier answer must not land under it. */
  const asked = useRef(initialApp.id);
  const ids = { app: useId(), codes: useId(), codesHint: useId(), codesErr: useId(), threshold: useId(), thresholdHint: useId(), thresholdErr: useId(), excluded: useId(), excludedHint: useId(), failure: useId() };
  const app = apps.find((a) => a.id === appId) ?? initialApp;

  const pick = (id: string) => {
    asked.current = id;
    setAppId(id);
    setSettings(null);
    setErrors({});
    setFailure(null);
    startLoad(async () => {
      const result = await loadEndpointSettings(project, id, endpoint.method, endpoint.path);
      if (asked.current !== id) return;
      if (!result.ok) {
        setFailure(result.error);
        return;
      }
      setSettings(result.settings);
      setDraft(settingsDraft(result.settings));
    });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!manage || !settings) return;
    const checked = checkSettingsDraft(draft);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setFailure(null);
    startTransition(async () => {
      const result = await saveEndpointSettings(project, app.id, endpoint.method, endpoint.path, checked.settings);
      if (!result.ok) {
        setFailure(result.error);
        return;
      }
      onSaved(apps.length > 1 ? `Settings saved for ${app.name}.` : "Settings saved.", app, result.settings);
    });
  };

  return (
    <Dialog title="Endpoint settings" className="ep-dialog" onClose={onClose} locked={pending} dismissable returnFocus={returnFocus}>
      <form className="ep-form" onSubmit={onSubmit} noValidate>
        <p className="ah-dialog__p ep-lead">
          <b>{endpoint.method}</b> <code>{endpoint.path}</code> in app {app.name}
        </p>
        {manage ? null : <p className="ep-note">You can see these settings. Only project admins can change them.</p>}
        {apps.length > 1 ? (
          <div className="ep-field">
            <label htmlFor={ids.app}>App</label>
            <select id={ids.app} className="ah-field ah-field--lg" value={appId} disabled={pending} onChange={(e) => pick(e.target.value)}>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {loading ? (
          <p className="ep-note" role="status">
            Loading the settings in {app.name}…
          </p>
        ) : null}
        <fieldset disabled={!manage || pending || !settings} className="ep-fields">
          <div className="ep-field">
            <label htmlFor={ids.codes}>Expected status codes</label>
            <input
              id={ids.codes}
              className="ah-field ah-field--lg ah-field--mono"
              inputMode="numeric"
              autoComplete="off"
              placeholder="404, 409"
              value={draft.codes}
              aria-invalid={errors.codes ? true : undefined}
              aria-describedby={`${ids.codesHint}${errors.codes ? ` ${ids.codesErr}` : ""}`}
              onChange={(e) => setDraft({ ...draft, codes: e.target.value })}
            />
            <p id={ids.codesHint} className="ep-hint">
              Responses with these codes are not counted as client or server errors.
            </p>
            {errors.codes ? (
              <p id={ids.codesErr} className="ep-err">
                {errors.codes}
              </p>
            ) : null}
          </div>
          <div className="ep-field">
            <label htmlFor={ids.threshold}>Response time threshold (ms)</label>
            <input
              id={ids.threshold}
              className="ah-field ah-field--lg ah-field--mono ep-short"
              inputMode="numeric"
              autoComplete="off"
              placeholder="App default"
              value={draft.threshold}
              aria-invalid={errors.threshold ? true : undefined}
              aria-describedby={`${ids.thresholdHint}${errors.threshold ? ` ${ids.thresholdErr}` : ""}`}
              onChange={(e) => setDraft({ ...draft, threshold: e.target.value })}
            />
            <p id={ids.thresholdHint} className="ep-hint">
              How fast this endpoint should answer. Requests within it count as fast, up to 4× it as OK, slower (or a 5xx) as too slow: that's its Apdex score. Leave empty to use the app's (500 ms unless changed).
            </p>
            {errors.threshold ? (
              <p id={ids.thresholdErr} className="ep-err">
                {errors.threshold}
              </p>
            ) : null}
          </div>
          <div className="ep-field ep-field--check">
            <input id={ids.excluded} type="checkbox" checked={draft.excluded} aria-describedby={ids.excludedHint} onChange={(e) => setDraft({ ...draft, excluded: e.target.checked })} />
            <label htmlFor={ids.excluded}>Exclude from dashboards</label>
            <p id={ids.excludedHint} className="ep-hint">
              Leaves the endpoint out of traffic totals, the endpoints list and errors. Its requests stay in the request log.
            </p>
          </div>
        </fieldset>
        {failure ? (
          <p id={ids.failure} className="ep-err" role="alert">
            {failure}
          </p>
        ) : null}
        <div className="ah-dialog__foot">
          <button type="button" className="ah-btn ah-btn--ghost ah-btn--sm" disabled={pending} onClick={onClose}>
            {manage ? "Cancel" : "Close"}
          </button>
          {manage ? (
            <button type="submit" className={`ah-btn ah-btn--primary ah-btn--sm${pending ? " is-loading" : ""}`} aria-disabled={pending || !settings || undefined}>
              Save settings
            </button>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
