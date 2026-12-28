"use client";

import { useEffect, useRef, useState } from "react";
import { DEFAULT_HIDDEN, TRAFFIC_COLUMNS, type TrafficColumnId, readHiddenColumns, saveHiddenColumns } from "@/lib/traffic-columns";
import { Icon } from "../icons";
import { PopMenu } from "../pop-menu";
import { Tip } from "../explore/tip";

const ATTR = "data-hide";

/**
 * The Columns menu, Explore's (the labelled Columns button, a find box, a checkbox per column, Reset
 * columns ⌘U), for the endpoints table: show or hide each column, remembered in this browser.
 * p50, p99 and Time spent start hidden (TRAFFIC_HIDDEN_COLUMNS); the page renders them hidden from the server.
 * The table stays server-rendered; hidden columns are named on the page (`data-hide`) and CSS
 * hides their cells.
 */
export function TrafficColumnsMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [hidden, setHidden] = useState<TrafficColumnId[]>([...DEFAULT_HIDDEN]);

  useEffect(() => setHidden(readHiddenColumns()), []);
  useEffect(() => {
    const page = document.querySelector<HTMLElement>(".page.tr");
    if (!page) return;
    if (hidden.length) page.setAttribute(ATTR, hidden.join(" "));
    else page.removeAttribute(ATTR);
  }, [hidden]);

  const save = (next: TrafficColumnId[]) => {
    setHidden(next);
    saveHiddenColumns(next);
  };

  // ⌘U resets the columns, as in Explore; not while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "u") {
        e.preventDefault();
        save([...DEFAULT_HIDDEN]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const list = TRAFFIC_COLUMNS.filter((c) => c.label.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <Tip label="Columns">
        <button
          ref={trigger}
          type="button"
          className="ah-btn ah-btn--secondary ah-btn--sm ex-tbtn"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="columns" />
          Columns
        </button>
      </Tip>
      <PopMenu open={open} onClose={() => setOpen(false)} triggerRef={trigger} label="Columns" role="dialog" align="end">
        <div className="exm-cols">
          <input type="search" className="ah-field ah-field--full" aria-label="Find a column" placeholder="Find a column…" value={search} autoComplete="off" onChange={(e) => setSearch(e.target.value)} />
          <ul className="exm-cols__list" aria-label="Columns">
            <li className="exm-cols__item">
              <label className="exm-cols__label">
                <input type="checkbox" checked disabled />
                Endpoint
              </label>
            </li>
            {list.map((c) => (
              <li key={c.id} className="exm-cols__item">
                <label className="exm-cols__label">
                  <input
                    type="checkbox"
                    checked={!hidden.includes(c.id)}
                    onChange={(e) => save(e.target.checked ? hidden.filter((h) => h !== c.id) : [...hidden, c.id])}
                  />
                  {c.label}
                </label>
              </li>
            ))}
          </ul>
          <div className="ex-views__actions">
            <Tip label="Reset columns" keys={["⌘", "U"]}>
              <button type="button" className="ah-btn ah-btn--ghost ah-btn--sm" aria-keyshortcuts="Meta+U" onClick={() => save([...DEFAULT_HIDDEN])}>
                Reset columns
              </button>
            </Tip>
          </div>
        </div>
      </PopMenu>
    </>
  );
}
