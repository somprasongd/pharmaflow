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
	problems    = "problems"     // rows without their file, or with one that is damaged or cannot be read
	manyMissing = "many_missing" // so many that it is more likely another disk, or none. The next one is in a day
	unreachable = "unreachable"  // nothing is known, and the next try goes on
)

// errOvertaken is a comparison that another program went on with, because this one did not say anything for an hour.
var errOvertaken = errors.New("files: another program goes on with this comparison")

// Compare looks once a week whether every row has its file, and which files have no row. It changes no row, and then
// removes files that had none for long enough. Call it every hour: the database knows whether it is time, so a restart
// of the program neither skips nor repeats a week, and what was looked at is not read again. It stops after s.pause, so
// that it does not hold the place of other jobs, and goes on the next time.
func (s *Shelf) Compare(ctx context.Context) error {
	began := time.Now()
	if err := s.compare(ctx, began); err != nil {
		return err
	}
	return s.clear(ctx, began)
}

func (s *Shelf) compare(ctx context.Context, began time.Time) error {
	var c filesdb.BeginCheckRow
	err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) { c, err = q.BeginCheck(ctx); return err })
	if db.NoRow(err) {
		return nil
	}
	if err != nil {
		return err
	}
	badInARow := 0
	now := filesdb.SaveCheckParams{Turn: c.Turn, AfterID: c.AfterID, RowsChecked: c.RowsChecked, Missing: c.Missing, Damaged: c.Damaged, Unreadable: c.Unreadable}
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
		if err = s.look(ctx, page, &now, &badInARow); err != nil {
			break
		}
		now.AfterID, now.RowsChecked = page[len(page)-1].ID, now.RowsChecked+int64(len(page))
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
	log.Error(ctx, "the files could not be compared with their rows, because the storage cannot be used. The next try is in a day, and no file is removed until then", log.Err(err))
	now.Seconds, now.Outcome = 24*3600, pgtype.Text{String: unreachable, Valid: true}
	return s.save(ctx, now)
}

// list tells the database which files there are. Only when it got to the end, it counts them and has the files forgotten
// that are gone.
func (s *Shelf) list(ctx context.Context, c filesdb.BeginCheckRow, now *filesdb.SaveCheckParams) error {
	if err := works(s.store.Check(ctx)); err != nil {
		return err
	}
	leave, err := s.store.alone(ctx)
	if err != nil {
		return err
	}
	defer leave()
	if err := s.sign(ctx, c); err != nil {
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
	var known int64
	if err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
		if err = q.ForgetFiles(ctx, c.StartedAt); err == nil {
			known, err = q.FilesLetGo(ctx)
		}
		return err
	}); err != nil {
		return err
	}
	now.LetGo = pgtype.Int8{Int64: known, Valid: true}
	now.Files, now.Loose = pgtype.Int8{Int64: files, Valid: true}, pgtype.Int8{Int64: loose, Valid: true}
	return nil
}

// marker is a file in the storage that is not one of a row: list leaves out such a name. It holds a random number that is
// new in every round, and the database keeps the one that it wrote last. While two databases go on comparing, also when
// one is an exact copy of the other, each finds the number of the other one, so neither removes what the other one needs.
const marker = "compared-by"

// alone says whether the number in the storage is still the one that this database wrote last.
func (s *Shelf) alone(ctx context.Context, wrote pgtype.UUID) bool {
	last, err := s.store.place.open(ctx, marker)
	for try := 1; errors.Is(err, ErrUnavailable) && try < 3; try++ {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(s.again):
		}
		last, err = s.store.place.open(ctx, marker)
	}
	return err == nil && wrote.Valid && string(last) == wrote.String()
}

// sign begins the 30 days of every file anew when this database was not alone, and then writes a new number, first into
// the database. When only one of the two gets it, they differ: nothing is removed, and the next round begins anew.
func (s *Shelf) sign(ctx context.Context, c filesdb.BeginCheckRow) error {
	alone := s.alone(ctx, c.Marker)
	if err := ctx.Err(); err != nil {
		return err
	}
	var number pgtype.UUID
	if err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
		if !alone {
			everything := pgtype.Timestamptz{InfinityModifier: pgtype.NegativeInfinity, Valid: true} // no mark was seen then
			if err := q.ForgetFiles(ctx, everything); err != nil {
				return err
			}
		}
		number, err = q.NewMarker(ctx, filesdb.NewMarkerParams{Alone: alone, Turn: c.Turn})
		return err
	}); db.NoRow(err) {
		return errOvertaken
	} else if err != nil {
		return err
	}
	if err := s.store.place.put(ctx, marker, []byte(number.String())); err != nil {
		log.Warn(ctx, "the storage did not take the file that says which database uses it, so no file is removed", log.Err(err))
	}
	return nil
}

// works takes what a try of the storage said. It is nil when the storage can be used, and ErrUnavailable when not, also
// when it does not give back what it got.
func works(err error) error {
	switch {
	case errors.Is(err, ErrUnchecked):
		return nil
	case errors.Is(err, ErrMissing), errors.Is(err, ErrDamaged):
		return &trouble{why: err}
	}
	return err
}

// hopeless is after how many bad files in a row one answer is enough. When a disk is not there, three answers for every
// row, with a wait between them, would take weeks.
const hopeless = 10

// look counts which of these files are missing, damaged or cannot be read. It asks three times before it says so. When
// the storage itself does not work, it counts nothing: a single bad file must not keep the others from being looked at.
func (s *Shelf) look(ctx context.Context, page []filesdb.FilesToCheckRow, now *filesdb.SaveCheckParams, badInARow *int) error {
	sum := *now
	for _, one := range page {
		err := s.store.Verify(ctx, one.StorageKey)
		for try := 1; err != nil && try < 3 && *badInARow < hopeless; try++ {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(s.again):
			}
			err = s.store.Verify(ctx, one.StorageKey)
		}
		*badInARow++
		switch {
		case err == nil:
			*badInARow = 0
		case errors.Is(err, ErrMissing):
			sum.Missing++
		case errors.Is(err, ErrDamaged):
			sum.Damaged++
		case errors.Is(err, ErrUnavailable):
			if err := works(s.store.try(ctx, nothingMore)); err != nil {
				return err
			}
			sum.Unreadable++
		default:
			return err
		}
	}
	*now = sum
	return ctx.Err()
}

func nothingMore(string) error { return nil }

func (s *Shelf) finish(ctx context.Context, now filesdb.SaveCheckParams) error {
	counts := []log.Attr{log.Count("rows", now.RowsChecked), log.Count("missing", now.Missing), log.Count("damaged", now.Damaged), log.Count("unreadable", now.Unreadable),
		log.Count("files", now.Files.Int64), log.Count("withoutRow", now.Loose.Int64)}
	now.Seconds, now.Finished, now.Outcome = 0, true, pgtype.Text{String: good, Valid: true}
	switch {
	case now.Missing > 10 && now.Missing > now.RowsChecked/10:
		now.Seconds, now.Outcome.String = 24*3600, manyMissing
	case now.Missing+now.Damaged+now.Unreadable > 0:
		now.Outcome.String = problems
	}
	if err := s.save(ctx, now); err != nil {
		return err
	}
	switch now.Outcome.String {
	case manyMissing:
		log.Error(ctx, "so many files are missing that the storage is probably not the right one: look whether the disk is there, the setting is right, and the account of the server has the right to read the files. No row was changed and no file removed, and the next comparison is in a day", counts...)
	case problems:
		log.Error(ctx, "some files are missing from the storage, damaged or cannot be read. No row was changed: take these files from a backup, and look whether the account of the server has the right to read those that cannot be read", counts...)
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

// clear removes files that had no row for long enough, no more than 100 after one comparison. The database says which, and
// why none may go (kept_because). Each one is counted there when it is gone, so whoever is stopped here only goes on.
func (s *Shelf) clear(ctx context.Context, began time.Time) error {
	var last filesdb.BeginRemovalRow
	var names []string
	err := s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
		if last, err = q.BeginRemoval(ctx); err == nil {
			names, err = q.FilesToRemove(ctx)
		}
		return err
	})
	if db.NoRow(err) {
		return nil
	}
	if err != nil {
		return err
	}
	loose := log.Count("withoutRow", last.Loose)
	if last.Loose > 0 { // finish and Compare told the other reasons
		switch last.KeptBecause {
		case "other_database":
			notAlone(ctx, loose)
		case "no_rows":
			log.Warn(ctx, "no file without a row is removed, because there is no row at all: this may not be the right database", loose)
		case "problems":
			log.Warn(ctx, "no file without a row is removed, because more than 5 rows, or more than a tenth, have no good file: this may not be the right storage", loose)
		case "too_many":
			log.Warn(ctx, "no file without a row is removed, because more than 5 of them, and more than a tenth of all files, never had one: this may not be the right database or storage", loose)
		}
	}
	end := filesdb.SaveRemovalParams{StartedAt: last.StartedAt, Ended: true, Alone: true}
	for i, name := range names {
		if i > 0 && time.Since(began) > s.pause {
			end.Ended = false
			break
		}
		if end.Alone = s.alone(ctx, last.Marker); !end.Alone { // also when the comparison was days ago
			if ctx.Err() != nil {
				return ctx.Err()
			}
			notAlone(ctx, loose)
			break
		}
		gone, err := s.remove(ctx, name)
		if err == nil {
			continue
		}
		if gone { // and not counted: its claim keeps it from the next try for an hour
			end.Ended, end.Seconds = false, max(end.Seconds, 2*3600)
			continue
		}
		if ctx.Err() != nil || !errors.Is(err, ErrUnavailable) {
			return err // the program stops, or the database has a problem
		}
		end.Ended, end.Seconds = false, 24*3600
		log.Error(ctx, "a file without a row could not be removed. The next try is in a day", log.Err(err))
		if works(s.store.try(ctx, nothingMore)) != nil {
			break
		}
	}
	var removed int64
	err = s.unscoped(ctx, func(ctx context.Context, q *filesdb.Queries) (err error) {
		removed, err = q.SaveRemoval(ctx, end)
		return err
	})
	if db.NoRow(err) {
		return errOvertaken
	}
	if err == nil && removed > 0 && len(names) > 0 {
		log.Info(ctx, "files that had no row for 30 days were removed from the storage. So many since the last comparison", log.Count("removed", removed))
	}
	return err
}

func notAlone(ctx context.Context, loose log.Attr) {
	log.Warn(ctx, "no file without a row is removed, because another database compared with this storage before, or that is not known. Every database needs its own storage: look whether a restored copy or an old machine still uses this one. The 30 days begin again", loose)
}

// unscoped runs one step of the weekly job, which has no shop: it looks at the files of all of them.
func (s *Shelf) unscoped(ctx context.Context, step func(context.Context, *filesdb.Queries) error) error {
	return s.db.Unscoped(ctx, "file.check", func(ctx context.Context, tx *db.Tx) error { return step(ctx, filesdb.New(tx)) })
}
