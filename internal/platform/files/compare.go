package files

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files/internal/filesdb"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// How a comparison ended, as platform.file_check has it. The page with the health of the system will show it (OPS-04).
const (
	good        = "good"
	problems    = "problems"     // a few rows have no file, or a damaged one
	manyMissing = "many_missing" // so many that it is more likely another disk, or none
	unreachable = "unreachable"  // nothing is known, and the next try goes on
)

// errOvertaken is a comparison that another program went on with, because this one did not say anything for an hour.
var errOvertaken = errors.New("files: another program goes on with this comparison")

// Compare looks once a week whether every row has its file, and which files have no row. It changes neither. Call it
// every hour: the database knows whether it is time, so a restart of the program neither skips nor repeats a week, and
// what was looked at is not read again. It stops after s.pause, so that it does not hold the place of other jobs, and
// goes on the next time.
func (s *Shelf) Compare(ctx context.Context) error {
	var c filesdb.BeginCheckRow
	err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) { c, err = q.BeginCheck(ctx); return err })
	if db.NoRow(err) {
		return nil
	}
	if err != nil {
		return err
	}
	began := time.Now()
	now := filesdb.SaveCheckParams{Turn: c.Turn, AfterID: c.AfterID, RowsChecked: c.RowsChecked, Missing: c.Missing, Damaged: c.Damaged}
	err = s.list(ctx, c, &now)
	for err == nil {
		var page []filesdb.FilesToCheckRow
		if err = s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
			page, err = q.FilesToCheck(ctx, now.AfterID)
			return err
		}); err != nil {
			break
		}
		if len(page) == 0 {
			return s.finish(ctx, now)
		}
		missing, damaged, failed := s.look(ctx, page)
		if err = failed; err != nil {
			break
		}
		now.AfterID, now.RowsChecked = page[len(page)-1].ID, now.RowsChecked+int64(len(page))
		now.Missing, now.Damaged = now.Missing+missing, now.Damaged+damaged
		if now.Missing > 10 && now.Missing > now.RowsChecked/10 {
			return s.finish(ctx, now)
		}
		now.Seconds = 3600
		if time.Since(began) > s.pause {
			now.Seconds = 0
			return s.save(ctx, now)
		}
		err = s.save(ctx, now)
	}
	if ctx.Err() != nil || !errors.Is(err, ErrUnavailable) {
		return err // the program stops, or the database has a problem
	}
	log.Error(ctx, "the files could not be compared with their rows, because the storage cannot be used. The next try is in a day", log.Err(err))
	now.Seconds, now.Outcome = 24*3600, pgtype.Text{String: unreachable, Valid: true}
	return s.save(ctx, now)
}

// list tells the database which files there are, and counts them only when it got to the end.
func (s *Shelf) list(ctx context.Context, c filesdb.BeginCheckRow, now *filesdb.SaveCheckParams) error {
	if err := s.store.Check(ctx); err != nil && !errors.Is(err, ErrUnchecked) {
		return err
	}
	var files, loose int64
	page := filesdb.NoteFilesParams{Seen: c.StartedAt, Epoch: c.Epoch}
	note := func() error {
		files += int64(len(page.Names))
		err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) error {
			n, err := q.NoteFiles(ctx, page)
			loose += n
			return err
		})
		page.Names, page.Modified = nil, nil
		return err
	}
	for file, err := range s.store.List(ctx) {
		if err != nil {
			return err
		}
		page.Names, page.Modified = append(page.Names, file.Name), append(page.Modified, pgtype.Timestamptz{Time: file.Modified, Valid: true})
		if len(page.Names) == 1000 {
			if err := note(); err != nil {
				return err
			}
		}
	}
	if err := note(); err != nil {
		return err
	}
	now.Files, now.Loose = pgtype.Int8{Int64: files, Valid: true}, pgtype.Int8{Int64: loose, Valid: true}
	return nil
}

// look says how many of these files are missing or damaged. It asks three times before it says so.
func (s *Shelf) look(ctx context.Context, page []filesdb.FilesToCheckRow) (missing, damaged int64, err error) {
	for try := range 3 {
		if try > 0 {
			select {
			case <-ctx.Done():
				return 0, 0, ctx.Err()
			case <-time.After(s.again):
			}
		}
		var bad []filesdb.FilesToCheckRow
		missing, damaged = 0, 0
		for _, one := range page {
			switch err := s.store.Verify(ctx, one.StorageKey); {
			case errors.Is(err, ErrMissing):
				missing++
			case errors.Is(err, ErrDamaged):
				damaged++
			case err != nil:
				return 0, 0, err
			default:
				continue
			}
			bad = append(bad, one)
		}
		if page = bad; len(page) == 0 {
			break
		}
	}
	return missing, damaged, nil
}

func (s *Shelf) finish(ctx context.Context, now filesdb.SaveCheckParams) error {
	counts := []log.Attr{log.Count("rows", now.RowsChecked), log.Count("missing", now.Missing), log.Count("damaged", now.Damaged),
		log.Count("files", now.Files.Int64), log.Count("withoutRow", now.Loose.Int64)}
	now.Finished, now.Outcome = true, pgtype.Text{String: good, Valid: true}
	switch {
	case now.Missing > 10 && now.Missing > now.RowsChecked/10:
		now.Outcome.String = manyMissing
	case now.Missing+now.Damaged > 0:
		now.Outcome.String = problems
	}
	if err := s.save(ctx, now); err != nil {
		return err
	}
	switch now.Outcome.String {
	case manyMissing:
		log.Error(ctx, "so many files are missing that the storage is probably not the right one: look whether the disk is there and the setting is right. The comparison stopped here, and no row was changed", counts...)
	case problems:
		log.Error(ctx, "some files are missing from the storage or damaged. No row was changed: take these files from a backup", counts...)
	default:
		log.Info(ctx, "every row has its file", counts...)
	}
	return nil
}

func (s *Shelf) save(ctx context.Context, now filesdb.SaveCheckParams) error {
	return s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) error {
		n, err := q.SaveCheck(ctx, now)
		if err == nil && n == 0 {
			err = errOvertaken
		}
		return err
	})
}

// unscoped runs one step of the weekly job, which has no shop: it looks at the files of all of them.
func (s *Shelf) unscoped(ctx context.Context, step func(context.Context, *filesdb.Queries) error) error {
	return s.db.Unscoped(ctx, "file.check", func(ctx context.Context, tx *db.Tx) error { return step(ctx, filesdb.New(tx)) })
}
