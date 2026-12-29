import { LoadingState } from "@/components/states";

// While the list or an Issue loads: only the content pane changes.
export default function Loading() {
  return (
    <div className="page">
      <LoadingState label="Loading errors…" />
    </div>
  );
}
