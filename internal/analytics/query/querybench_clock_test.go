//go:build integration && querybench

package query

import "time"

// SetNow fixes the clock of s, so that two versions of the code read the same
// windows of the data tools/querybench loads.
func (s *Service) SetNow(now func() time.Time) { s.now = now }
