package disk

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	enough  = `"INFO","msg":"the disk with the folder of this log has enough free space","freeMB":`
	filling = `"WARN","msg":"the disk with the folder of this log is filling up: make room. PostgreSQL stops when its disk is full","freeMB":`
	full    = `"ERROR","msg":"the disk with the folder of this log is almost full: make room now. PostgreSQL stops when its disk is full","freeMB":`
	unknown = `"WARN","msg":"the free space of the disk with the folder of this log is unknown, so nothing warns before it is full","error":`
)

// watched runs a watch in a time of its own. The function says what is left at each moment, and it returns the lines
// about it with their level.
func watched(t *testing.T, lasts time.Duration, left func(since time.Duration) (uint64, error), look func(*Watch)) (lines []string) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		dir, begin := t.TempDir(), time.Now()
		done := log.Open(dir)
		ctx, stop := context.WithCancel(t.Context())
		w := start(ctx, dir, func(string) (uint64, error) { return left(time.Since(begin)) })
		time.Sleep(lasts + time.Second)
		if look != nil {
			look(w)
		}
		stop()
		synctest.Wait()
		done()
		names, _ := fs.Glob(os.DirFS(dir), "*.log")
		for _, name := range names {
			text, err := fs.ReadFile(os.DirFS(dir), name)
			if err != nil {
				t.Fatal(err)
			}
			for line := range strings.Lines(string(text)) {
				if _, rest, ok := strings.Cut(line, `"level":`); ok && !strings.Contains(line, "only the disk with the folder of this log is watched") {
					lines = append(lines, strings.TrimSuffix(rest, "}\n"))
				}
			}
		}
	})
	return lines
}

func compare(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %d lines, want %d: %s", len(got), len(want), strings.Join(got, "\n"))
	}
	for i := range want {
		if !strings.HasPrefix(got[i], want[i]) {
			t.Errorf("line %d: got %s, want %s", i+1, got[i], want[i])
		}
	}
}

// falls gives one value a minute, and then the last one for ever.
func falls(mb ...uint64) func(time.Duration) (uint64, error) {
	return func(since time.Duration) (uint64, error) {
		return mb[min(int(since/time.Minute), len(mb)-1)] << 20, nil
	}
}

func TestEachChangeIsSaidOnce(t *testing.T) {
	for _, c := range []struct {
		name string
		mb   []uint64
		want []string
	}{
		{"it fills up, and somebody makes room", []uint64{9000, 8000, 5120, 5119, 5000, 2048, 2047, 100, 0, 9000, 8000},
			[]string{enough + "9000", filling + "5119", full + "2047", enough + "9000"}},
		{"it is almost full at the start", []uint64{2047}, []string{full + "2047"}},
		{"up and down at the first limit", []uint64{5119, 5121, 5119, 5631, 5119, 5632, 5121}, []string{filling + "5119", enough + "5632"}},
		{"up and down at the second limit", []uint64{2047, 2049, 2047, 2559, 2047, 2560, 2049, 5631, 5632}, []string{full + "2047", filling + "2560", enough + "5632"}},
		{"from almost full to a little more than the first limit", []uint64{2047, 5121, 5632}, []string{full + "2047", filling + "5121", enough + "5632"}},
	} {
		t.Run("OPS-04/S2 "+c.name, func(t *testing.T) {
			compare(t, watched(t, 20*time.Minute, falls(c.mb...), nil), c.want...)
		})
	}
}

func TestStateThatLasts(t *testing.T) {
	for _, c := range []struct {
		name  string
		mb    uint64
		lasts time.Duration
		want  []string
	}{
		{"filling up, not yet a day", 4000, 24*time.Hour - 2*time.Minute, []string{filling}},
		{"filling up, two days", 4000, 48 * time.Hour, []string{filling, filling, filling}},
		{"almost full, not yet an hour", 1000, 58 * time.Minute, []string{full}},
		{"almost full, two hours", 1000, 2 * time.Hour, []string{full, full, full}},
		{"enough, a week", 9000, 7 * 24 * time.Hour, []string{enough}},
	} {
		t.Run("OPS-04/S3 "+c.name, func(t *testing.T) {
			compare(t, watched(t, c.lasts, falls(c.mb), nil), c.want...)
		})
	}
}

func TestMarginAfterALookThatFails(t *testing.T) {
	t.Run("OPS-04/S4 it was filling up before", func(t *testing.T) {
		got := watched(t, 10*time.Minute, func(since time.Duration) (uint64, error) {
			switch {
			case since < time.Minute:
				return 4900 << 20, nil
			case since < 2*time.Minute:
				return 0, errors.New("gone")
			case since < 5*time.Minute:
				return 5130 << 20, nil
			}
			return 5632 << 20, nil
		}, nil)
		compare(t, got, filling+"4900", unknown, filling+"5130", enough+"5632")
	})
}

func TestSpaceThatCannotBeMeasured(t *testing.T) {
	nothing := func(t *testing.T) func(*Watch) {
		return func(w *Watch) {
			if s := w.Space(); s.State != Unknown || s.Free != nil {
				t.Error(s)
			}
		}
	}
	for _, c := range []struct {
		name string
		err  error
		why  string
	}{
		{"no folder", fs.ErrNotExist, "file does not exist"},
		{"no size", errNoSize, "does not tell its size"},
	} {
		t.Run("OPS-04/S4 "+c.name, func(t *testing.T) {
			got := watched(t, 25*time.Hour, func(time.Duration) (uint64, error) { return 0, c.err }, nothing(t))
			compare(t, got, unknown, unknown)
			if !strings.Contains(got[0], c.why) {
				t.Error("the log does not say why: ", got[0])
			}
		})
	}
	t.Run("OPS-04/S4 folders of this system that have no size", func(t *testing.T) {
		for _, folder := range []string{"/proc", "/System/Volumes/Data/home"} { // of Linux and of macOS
			if left, err := free(folder); err == nil {
				t.Error(folder, left)
			}
		}
	})
	t.Run("OPS-04/S4 it could be measured before, and later again", func(t *testing.T) {
		left := func(since time.Duration) (uint64, error) {
			if since > 90*time.Second && since < 4*time.Minute-time.Second {
				return 0, errors.New("gone")
			}
			return 9000 << 20, nil
		}
		compare(t, watched(t, 2*time.Minute, left, nothing(t)), enough, unknown)
		compare(t, watched(t, 10*time.Minute, left, func(w *Watch) {
			if s := w.Space(); s.State != Enough || s.Free == nil || *s.Free != 9000<<20 {
				t.Error(s)
			}
		}), enough, unknown, enough)
	})
	t.Run("OPS-04/S4 a folder that is not there", func(t *testing.T) {
		if left, err := free(filepath.Join(t.TempDir(), "no")); !errors.Is(err, fs.ErrNotExist) {
			t.Error(left, err)
		}
	})
	for _, c := range []struct {
		name  string
		hangs time.Duration // since the start
		want  []string
	}{
		{"a look hangs", time.Minute, []string{enough, unknown, enough}},
		{"the first look hangs", 0, []string{unknown, enough}},
	} {
		t.Run("OPS-04/S5 "+c.name, func(t *testing.T) {
			calls := 0
			got := watched(t, 5*time.Minute+10*time.Second, func(since time.Duration) (uint64, error) {
				if calls++; since >= c.hangs && since < c.hangs+time.Second {
					time.Sleep(4*time.Minute - 30*time.Second)
				}
				return 9000 << 20, nil
			}, func(w *Watch) {
				if s := w.Space(); s.State != Enough {
					t.Error(s)
				}
			})
			compare(t, got, c.want...)
			if len(got) > 1 && !strings.Contains(strings.Join(got, ""), "does not answer") {
				t.Error("the log does not say why: ", got)
			}
			if calls > 4 { // not once more every minute while it hangs
				t.Error(calls, "looks")
			}
		})
	}
	t.Run("OPS-04/S5 a look that hangs does not hold up the start", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			begin, end := time.Now(), make(chan bool)
			ctx, stop := context.WithCancel(t.Context())
			w := start(ctx, "", func(string) (uint64, error) { <-end; return 9000 << 20, nil })
			if took := time.Since(begin); took > soon {
				t.Error(took)
			}
			time.Sleep(time.Hour)
			nothing(t)(w)
			stop()
			close(end)
		})
	})
	t.Run("OPS-04/S5 nobody looks any more", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ctx, stop := context.WithCancel(t.Context())
			w := start(ctx, "", func(string) (uint64, error) { return 9000 << 20, nil })
			stop()
			time.Sleep(3 * time.Minute)
			if s := w.Space(); s.State != Enough {
				t.Error(s)
			}
			time.Sleep(time.Second)
			nothing(t)(w)
		})
	})
	t.Run("OPS-04/S5 the code breaks", func(t *testing.T) {
		got := watched(t, 5*time.Minute, func(since time.Duration) (uint64, error) {
			if since > 90*time.Second && since < 150*time.Second {
				panic("made up")
			}
			return 9000 << 20, nil
		}, nil)
		compare(t, got, enough, unknown, enough)
		if !strings.Contains(got[1], "disk_test.go") || strings.Contains(got[1], "made up") {
			t.Error(got[1])
		}
	})
}

// df asks the system in the way of an administrator. Windows has none.
func TestSpaceOfThisMachine(t *testing.T) {
	t.Run("OPS-04/S6", func(t *testing.T) {
		dir := t.TempDir()
		got, err := free(dir)
		if err != nil || got == 0 {
			t.Fatal(got, err)
		}
		df := exec.Command("df", "-Pk", ".")
		df.Dir = dir
		out, err := df.Output()
		if errors.Is(err, exec.ErrNotFound) {
			return
		} else if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(string(out)), "\n")
		column := strings.Fields(lines[len(lines)-1])
		want, err := strconv.ParseUint(column[3], 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		// Other programs write at the same time.
		if want *= 1024; max(got, want)-min(got, want) > max(got, want)/10 {
			t.Errorf("%d bytes, and df says %d", got, want)
		}
	})
}
