import { describe, expect, it } from "vitest";
import {
  checkSettings,
  checkSettingsDraft,
  isExpected,
  loadSettingsError,
  parseEndpointRef,
  QUICK_EXPECTED,
  settingsBody,
  settingsDraft,
  settingsError,
  thresholdText,
  toggleExpected,
  withThreshold,
} from "./endpoint-settings";

describe("parseEndpointRef", () => {
  it("upper-cases the method and refuses what the API would", () => {
    expect(parseEndpointRef("get", "/orders/{id}")).toEqual({ method: "GET", path: "/orders/{id}" });
    for (const [m, p] of [["G3T", "/x"], ["GET", "x"], ["GET", `/${"x".repeat(1024)}`]]) expect(parseEndpointRef(m, p)).toBeNull();
  });
});

describe("settings", () => {
  it("drafts saved settings for the form", () => {
    expect(settingsDraft({ expected_status_codes: [404, 409], latency_threshold_ms: 250, excluded: true })).toEqual({ codes: "404, 409", threshold: "250", excluded: true });
    expect(settingsDraft({ expected_status_codes: null, latency_threshold_ms: null, excluded: false })).toEqual({ codes: "", threshold: "", excluded: false });
  });

  it("checks the form: codes by comma or space, deduplicated and sorted; empty threshold is the app default", () => {
    expect(checkSettingsDraft({ codes: "409 404, 404", threshold: " ", excluded: false })).toEqual({
      ok: true,
      settings: { expected_status_codes: [404, 409], latency_threshold_ms: null, excluded: false },
    });
    expect(checkSettingsDraft({ codes: "", threshold: "750", excluded: true })).toEqual({ ok: true, settings: { expected_status_codes: [], latency_threshold_ms: 750, excluded: true } });
  });

  it("says what is wrong with each field", () => {
    const bad = checkSettingsDraft({ codes: "404, 4o4", threshold: "0", excluded: false });
    expect(bad).toEqual({
      ok: false,
      errors: {
        codes: "“4o4” is not a status code. Use codes from 100 to 599, like 404, 409.",
        threshold: "Enter whole milliseconds from 1 to 600,000, or leave it empty for the app default.",
      },
    });
    expect(checkSettingsDraft({ codes: "600", threshold: "1.5", excluded: false }).ok).toBe(false);
    const many = Array.from({ length: 33 }, (_, i) => 400 + i).join(",");
    expect(checkSettingsDraft({ codes: many, threshold: "", excluded: false })).toEqual({ ok: false, errors: { codes: "Mark at most 32 status codes as expected." } });
  });

  it("re-checks what reaches the Server Action", () => {
    expect(checkSettings({ expected_status_codes: [409, 404, 409], latency_threshold_ms: null, excluded: false })).toEqual({
      ok: true,
      settings: { expected_status_codes: [404, 409], latency_threshold_ms: null, excluded: false },
    });
    for (const bad of [null, "x", { expected_status_codes: [404], latency_threshold_ms: null }, { expected_status_codes: [99], latency_threshold_ms: null, excluded: false }, { expected_status_codes: [], latency_threshold_ms: 0, excluded: false }, { expected_status_codes: "404", latency_threshold_ms: null, excluded: false }]) {
      expect(checkSettings(bad).ok).toBe(false);
    }
  });

  it("answers a sentence for API errors", () => {
    expect(settingsError("forbidden")).toBe("Only project admins can change endpoint settings.");
    expect(settingsError("timeout")).toBe("We couldn’t reach APILens. Check your connection and try again.");
    expect(settingsError("whatever")).toBe("Something went wrong. Try again in a moment.");
  });
});

describe("row menu settings", () => {
  const saved = { expected_status_codes: [409], latency_threshold_ms: 250, excluded: false };

  it("keeps every other setting when it toggles 404", () => {
    expect(isExpected(saved, QUICK_EXPECTED)).toBe(false);
    const marked = toggleExpected(saved, QUICK_EXPECTED);
    expect(marked).toEqual({ expected_status_codes: [404, 409], latency_threshold_ms: 250, excluded: false });
    expect(toggleExpected(marked, QUICK_EXPECTED)).toEqual({ expected_status_codes: [409], latency_threshold_ms: 250, excluded: false });
    expect(toggleExpected({ expected_status_codes: null, latency_threshold_ms: null, excluded: true }, 404)).toEqual({ expected_status_codes: [404], latency_threshold_ms: null, excluded: true });
  });

  it("sends the saved settings back unchanged", () => {
    expect(settingsBody({ expected_status_codes: [409, 404], latency_threshold_ms: null, excluded: true })).toEqual({ expected_status_codes: [404, 409], latency_threshold_ms: null, excluded: true });
  });

  it("checks a typed threshold, empty meaning the app default", () => {
    expect(withThreshold(saved, " 900 ")).toEqual({ ok: true, settings: { expected_status_codes: [409], latency_threshold_ms: 900, excluded: false } });
    expect(withThreshold(saved, "")).toEqual({ ok: true, settings: { expected_status_codes: [409], latency_threshold_ms: null, excluded: false } });
    expect(withThreshold(saved, "0")).toEqual({ ok: false, error: "Enter whole milliseconds from 1 to 600,000, or leave it empty for the app default." });
    expect(withThreshold(saved, "1.5s").ok).toBe(false);
  });

  it("words the threshold and read failures", () => {
    expect(thresholdText(null)).toBe("App default");
    expect(thresholdText(1500)).toBe("1,500 ms");
    expect(loadSettingsError("forbidden")).toBe("We couldn’t load this endpoint’s settings just now. Try again in a moment.");
    expect(loadSettingsError("timeout")).toBe("We couldn’t reach APILens. Check your connection and try again.");
  });
});
