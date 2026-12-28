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
