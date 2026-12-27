package server

import (
	"fmt"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestVersionsInTheLog(t *testing.T) {
	p, start := pageOf(fstest.MapFS{}), time.Now()
	lines := map[int64]int{}
	says := func(device int64, version string, after time.Duration) {
		if p.isNew(device, version, start.Add(after)) {
			lines[device]++
		}
	}
	for i := range 1000 {
		says(1, fmt.Sprintf("Old_56789-12345%d", i%2), time.Duration(i)*time.Hour) // two tabs in turn
		says(2, fmt.Sprintf("%016d", i), time.Duration(i)*time.Second)
		says(2, strings.Repeat("x", 20+i), time.Duration(i)*time.Second)
	}
	says(2, "Real_change_1234", 59*time.Minute)
	says(3, "Real_change_1234", 59*time.Minute)
	if lines[1] != 2 || lines[2] != mostLines || lines[3] != 1 {
		t.Errorf("OFF-01/S19 lines of each device: %v", lines)
	}
	says(2, "Real_change_1234", time.Hour)
	says(2, "Real_change_1234", 5*time.Hour)
	if lines[2] != mostLines+1 {
		t.Errorf("OFF-01/S19 a change is not told once when the hour is over: %v", lines)
	}
	if at := p.others[2]; len(strings.Join(at.versions[:], "")) > mostLines*16 {
		t.Errorf("OFF-01/S19 too much is remembered: %q", at.versions)
	}
}
