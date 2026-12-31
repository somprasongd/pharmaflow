package dbtest

import (
	"flag"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// Almost all the time of a test goes to waiting for PostgreSQL, so those with a database run at the same time (gate/S65).
// go test also tests as many packages at once as there are processors, and all share the connections of one
// PostgreSQL and the processors: most tests have 2 or 3, and few have 8. These are the tests with a database in all packages, and in one.
const inAll, inOne = 24, 3

func atOnce(processors int) int { return max(1, min(inOne, inAll/processors)) }

func init() {
	if testing.Testing() { // make dev has this package too
		testing.Init() // makes the flag. What go test gets as -parallel is read later, and counts.
		_ = flag.Set("test.parallel", strconv.Itoa(atOnce(runtime.GOMAXPROCS(0))))
	}
}

// how says of each test that has begun whether it runs alone, by its name. alone says why all of a package do.
var how, alone = new(sync.Map), ""

// together lets the rest of the test run at the same time as that of others. It waits until those that run alone have
// ended. A part of a test does as the test does.
func together(t testing.TB) {
	one, ok := t.(*testing.T)
	if !ok || alone != "" || strings.Contains(t.Name(), "/") {
		return
	}
	if _, known := how.LoadOrStore(t.Name(), false); !known {
		t.Cleanup(func() { how.Delete(t.Name()) })
		one.Parallel()
	}
}

// Alone keeps other tests of the package from running at the same time as this one, and says why: it changes something that
// they have too, such as a variable or the log, or it fails when the machine is slow. It comes before the test makes a database.
func Alone(t testing.TB, why string) {
	t.Helper()
	name, _, isPart := strings.Cut(t.Name(), "/")
	isAlone, known := how.Load(name)
	if known && isAlone == false {
		t.Fatalf("gate/S65 other tests run at the same time as this one: say dbtest.Alone before it makes a database, because %s", why)
	}
	if !known && !isPart {
		how.Store(name, true)
		t.Cleanup(func() { how.Delete(name) })
	}
}

// AllAlone is Alone for every test of a package. It is for TestMain or init.
func AllAlone(why string) { alone = why }
