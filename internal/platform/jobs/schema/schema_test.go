package schema

import (
	"crypto/sha256"
	"encoding/hex"
	"log/slog"
	"testing"

	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

// The SQL that shops have run. A shop runs a migration once, so the SQL of a version must never change.
const released = "b88fde707d405525caafdec53b81c42da293bc566f7f97f442aa66e613ca6d7d"

func TestRiverWantsTheTablesThatWeMake(t *testing.T) {
	m, err := rivermigrate.New(riverpgxv5.New(nil), &rivermigrate.Config{Schema: Name, Logger: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	all := m.AllVersions()
	if newest := all[len(all)-1].Version; newest != first {
		t.Errorf("jobs/S11 River now needs version %d of its tables, and our migrations end at %d: add a migration that goes on from there (docs/design/05-data-model.md)", newest, first)
	}
	sum := sha256.New()
	for _, one := range all[:min(first, len(all))] {
		sum.Write([]byte(one.SQLUp))
	}
	if got := hex.EncodeToString(sum.Sum(nil)); got != released {
		t.Errorf("jobs/S11 River changed the SQL of a version that shops already have. Read what is different and add a migration for those shops, then write %s here", got)
	}
}
