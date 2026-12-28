package server_test

import (
	"context"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// The program removes the secret half of an old key by itself, soon after it starts.
func TestOldKeysAreForgotten(t *testing.T) {
	d := dbtest.New(t)
	if err := dbtest.Exec(t, d.Owner, `insert into org.organization (name) values ('เครือสมมติ'); insert into org.legal_entity (organization_id, name) values (1, 'กิจการสมมติ');
		insert into org.pin_key (legal_entity_id, public_key, private_key, replaced_at)
			select 1, decode(repeat('04', 65), 'hex'), decode(repeat('01', 32), 'hex'), now() - days * interval '1 day' from unnest(array[61, 59]) days`); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	queue, err := jobs.Start(ctx, d.App, server.Jobs(d.App, files.Folder(t.TempDir()))...)
	if err != nil {
		stop()
		t.Fatal("OFF-01/S172", err)
	}
	defer func() { stop(); soon.From(t, "the end of the queue", queue.Stopped()) }()
	got := ""
	for end := time.Now().Add(20 * time.Second); got != "59" && time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if err := d.Owner.QueryRow(t.Context(), "select string_agg(extract(day from now() - replaced_at)::text, ' ' order by replaced_at) from org.pin_key where private_key is not null").Scan(&got); err != nil {
			t.Fatal("OFF-01/S172", err)
		}
	}
	if got != "59" {
		t.Errorf("OFF-01/S172 the keys with a secret half were replaced so many days ago: %q", got)
	}
}

// The program compares the files by itself, soon after it starts.
func TestFilesAreCompared(t *testing.T) {
	d := dbtest.New(t)
	ctx, stop := context.WithCancel(t.Context())
	queue, err := jobs.Start(ctx, d.App, server.Jobs(d.App, files.Folder(t.TempDir()))...)
	if err != nil {
		stop()
		t.Fatal("files/S40", err)
	}
	defer func() { stop(); soon.From(t, "the end of the queue", queue.Stopped()) }()
	got := ""
	for end := time.Now().Add(time.Minute); got != "good" && time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if err := d.Owner.QueryRow(t.Context(), "select coalesce(outcome, '') from platform.file_check").Scan(&got); err != nil {
			t.Fatal("files/S40", err)
		}
	}
	if got != "good" {
		t.Errorf("files/S40 the last comparison: %q", got)
	}
}
