package query

import (
	"testing"
	"time"
)

// TestNewestSteps: the steps the log is read in cover the window once, newest
// first, and start short however long the window is.
func TestNewestSteps(t *testing.T) {
	to := time.Date(2026, 12, 28, 11, 0, 0, 0, time.UTC)
	for _, span := range []time.Duration{time.Second, 10 * time.Minute, 15 * time.Minute, time.Hour, 24 * time.Hour, 7 * 24 * time.Hour} {
		steps := newestSteps(to.Add(-span), to)
		if len(steps) == 0 || len(steps) > 6 {
			t.Fatalf("%s: %d steps", span, len(steps))
		}
		end := to
		for i, s := range steps {
			if !s.to.Equal(end) || !s.from.Before(s.to) {
				t.Fatalf("%s: step %d is %s to %s, want it to end at %s", span, i, s.from, s.to, end)
			}
			end = s.from
		}
		if !end.Equal(to.Add(-span)) {
			t.Fatalf("%s: the steps end at %s", span, end)
		}
		if first := steps[0]; first.to.Sub(first.from) != min(span, listFirstStep) {
			t.Fatalf("%s: the first step is %s long", span, first.to.Sub(first.from))
		}
	}
	if steps := newestSteps(to, to); len(steps) != 0 {
		t.Fatalf("an empty window has %d steps", len(steps))
	}
}
