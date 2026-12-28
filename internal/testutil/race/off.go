//go:build !race

// Package race tells tests whether they run under the race detector, which
// slows code several times over: time budgets are not judged under it.
package race

// Enabled reports whether the race detector is on.
const Enabled = false
