import { Fragment } from "react";
import type { TotalsPart } from "@/lib/traffic";

/**
 * The totals over Traffic's bars, on the legend's row where Explore has its own, and on a row above
 * the chart where the two do not fit side by side. Each number carries its change against the
 * previous period when there is one: an arrow, the amount and the word worse or better, so the
 * colour only repeats what the text says. `vs` ends the line, naming that period once.
 */
export function TrafficTotals({ parts, vs }: { parts: readonly TotalsPart[]; vs?: string }) {
  return (
    <div className="tr-totals">
      <p className={`tr-totals__line${vs ? " has-vs" : ""}`}>
        {parts.map((p, i) => (
          <Fragment key={p.word}>
            <span className="tr-totals__part">
              <span className="tr-totals__n">{p.n}</span> {p.word}
              {p.change ? (
                <>
                  {" "}
                  <span className={`tr-change tr-change--${p.change.tone}`} aria-hidden="true">
                    {p.change.text}
                  </span>
                  <span className="tr-vh">{p.change.spoken}</span>
                </>
              ) : null}
              {i < parts.length - 1 || vs ? " ·" : null}
            </span>{" "}
          </Fragment>
        ))}
        {vs ? <span className="tr-totals__part">{vs}</span> : null}
      </p>
    </div>
  );
}
