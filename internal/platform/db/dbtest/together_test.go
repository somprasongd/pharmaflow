package dbtest

import (
	"flag"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Those of TestTogether run in a program of their own, which it starts. Elsewhere they do nothing.
var here1, here2, inTogether = make(chan bool, 1), make(chan bool, 1), os.Getenv("PF_TEST_TOGETHER") != ""

func meets(t *testing.T, here, other chan bool) {
	if inTogether {
		New(t)
		here <- true
		soon.From(t, "another test that runs at the same time", other)
	}
}

func TestTogetherAlone(t *testing.T) {
	if !inTogether {
		return
	}
	Alone(t, "made up")
	New(t)
	t.Run("part", func(t *testing.T) { New(t); Alone(t, "made up") })
	if len(here1)+len(here2) != 0 {
		t.Error("another test runs at the same time")
	}
}

func TestTogetherOne(t *testing.T) { meets(t, here1, here2) }
func TestTogetherTwo(t *testing.T) { meets(t, here2, here1) }

func TestTogether(t *testing.T) {
	if is, want := flag.Lookup("test.parallel").Value.String(), strconv.Itoa(atOnce(runtime.GOMAXPROCS(0))); is != want {
		t.Errorf("gate/S65 %s tests run at the same time, want %s: is go test called with -parallel?", is, want)
	}
	cmd := exec.CommandContext(t.Context(), "go", "test", "-count=2", "-parallel=2", "-timeout=5m", "-run=^TestTogether(One|Alone|Two)$", ".")
	cmd.Env = append(os.Environ(), "PF_TEST_TOGETHER=yes")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("gate/S65 %v\n%s", err, out)
	}
}

func TestAloneComesFirst(t *testing.T) {
	New(t)
	f, ended := &failing{TB: t}, make(chan bool)
	go func() { defer close(ended); Alone(f, "made up") }()
	soon.From(t, "the end of Alone", ended)
	if !strings.Contains(f.said, "dbtest.Alone before") || !strings.Contains(f.said, "made up") {
		t.Errorf("gate/S65 it says %q", f.said)
	}
}

// As if each test had 8 connections, which few have. The rest is for other work on this machine.
func TestConnectionsAreEnough(t *testing.T) {
	text, err := os.ReadFile("../../../../compose.yaml")
	most, _ := strconv.Atoi(strings.TrimPrefix(regexp.MustCompile(`max_connections=\d+`).FindString(string(text)), "max_connections="))
	for processors := 1; processors <= inAll; processors++ {
		if n := atOnce(processors) * processors; n > inAll || n*8 > most*9/10 {
			t.Errorf("gate/S65 %d tests at once on %d processors, for %d connections in compose.yaml: %v", n, processors, most, err)
		}
	}
}
