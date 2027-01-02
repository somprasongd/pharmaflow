package customer

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// What the files of one customer say about their health (CUS-01/S30, and CUS-03/S40 for files that were merged). HealthOf is the only way to it. An owner who
// opens it when that is needed (org.OpenHealth) comes with the consent, issue 55. No error and no log may hold anything of this.

// Use says whether there is anything to go by. Only with Usable does the rest say something. Empty: nobody asked for it.
type Use string

const (
	Usable    Use = "usable"
	NoRight   Use = "no_right"   // whoever works here may not see it. The same whether there is something or not
	NoConsent Use = "no_consent" // the customer did not agree. Also the same for both
)

// Is is what is known of one thing. "Not known" is never kept, so it is NotAsked.
type Is string

const (
	NotAsked Is = "not_asked"
	None     Is = "none" // asked, and there is none
	Yes      Is = "yes"  // with an empty list: nobody wrote down which
)

// Said is one time that somebody was asked. Staff wrote it down.
type Said struct {
	At          time.Time
	Staff, Shop int64
	IsConfirmed bool // by a pharmacist
}

type Answer struct {
	Is         Is
	Said       *Said // the last time that somebody said this. Nil: nobody was asked, or it came from another program
	IsConflict bool  // it is Yes, but the last time that anybody was asked, the answer was no. Asking again and hearing yes ends it
}

// Drug is one thing on a list: an ingredient, a group of them (a topic of the central data), or only the words that were said.
type Drug struct {
	Ingredient  *int64
	Group, Text *string
	Said        *Said // nil: it came from another program
}

// Health is what somebody may see of it. A condition that is not in the list was not asked about.
type Health struct {
	AllergiesUse Use
	Allergy      Answer
	Allergies    []Drug // those that no pharmacist ended

	HealthUse  Use
	Conditions map[string]Answer // by the topic of the central data
	Medicine   Answer
	Medicines  []Drug
}

// HealthOf gives what whoever works here may see of the customer with this key, and writes down that they looked, in the same transaction. about:
// org.ViewAllergies, org.ViewHealth (conditions, and what somebody takes) or both: each is a right, and what it lets somebody see. Call it before tx locks
// anything else. The answer for a key of another legal entity is the one for a key that nobody has.
func HealthOf(ctx context.Context, tx *db.Tx, key pgtype.UUID, about ...org.Right) (Health, error) {
	return healthOf(ctx, tx, key, hasConsent, about)
}

// hasConsent says whether the customer agreed that the shop keeps and uses this. Nobody can say so yet. Issue 55 has to answer for each of the two things and
// for each file: an allergy from another program may warn before there is a consent, and files that were merged may not agree (docs/design/04 section 5).
func hasConsent(context.Context, db.Reader, Files) (bool, error) { return false, nil }

type consent func(context.Context, db.Reader, Files) (bool, error)

func healthOf(ctx context.Context, tx *db.Tx, key pgtype.UUID, mayUse consent, about []org.Right) (Health, error) {
	var out Health
	all := []struct {
		right org.Right
		name  string // in the log of who looked
		use   *Use
		read  func(context.Context, *customerdb.Queries, []int64) error
	}{{org.ViewAllergies, "allergies", &out.AllergiesUse, out.readAllergies}, {org.ViewHealth, "health", &out.HealthUse, out.readHealth}}
	for _, one := range all { // the rights before the files, as merge and split do
		if !slices.Contains(about, one.right) {
			continue
		}
		*one.use = NoConsent
		if err := org.LockRights(ctx, tx, one.right); errors.Is(err, org.ErrForbidden) {
			*one.use = NoRight // also when there is no such file
		} else if err != nil {
			return Health{}, err
		}
	}
	if out.AllergiesUse != NoConsent && out.HealthUse != NoConsent {
		return out, nil
	}
	files, err := lockFiles(ctx, tx, key)
	if err != nil {
		return Health{}, err
	}
	for _, one := range all {
		if *one.use != NoConsent {
			continue
		}
		isUsable, err := mayUse(ctx, tx, files)
		if err == nil && isUsable {
			*one.use = Usable
			if err = customerdb.New(tx).LogHealthOpened(ctx, customerdb.LogHealthOpenedParams{Ids: files.IDs, About: one.name}); err == nil {
				err = one.read(ctx, customerdb.New(tx), files.IDs)
			}
		}
		if err != nil {
			return Health{}, err
		}
	}
	return out, nil
}

// lockFiles is FilesOf for who reads more of them: nobody merges or splits them before tx ends. They are locked as merge and split do.
func lockFiles(ctx context.Context, tx *db.Tx, key pgtype.UUID) (Files, error) {
	files, err := FilesOf(ctx, tx, key)
	for was := []pgtype.UUID(nil); err == nil && !slices.Equal(files.Keys, was); { // again when somebody did while this waited
		was = files.Keys
		if err = customerdb.New(tx).LockCustomers(ctx, was); err == nil {
			files, err = FilesOf(ctx, tx, key)
		}
	}
	if err == nil && len(files.IDs) == 0 {
		err = errNoCustomer
	}
	return files, err
}

type answered = customerdb.ListAskedRow

func (h *Health) readAllergies(ctx context.Context, q *customerdb.Queries, files []int64) error {
	all, err := q.ListAsked(ctx, customerdb.ListAskedParams{Ids: files, IsAllergy: true})
	if err != nil {
		return err
	}
	rows, err := q.ListAllergies(ctx, files)
	for _, row := range rows {
		if !row.IsEnded {
			h.Allergies = append(h.Allergies, Drug{row.IngredientID, row.DrugGroup, row.RawText, saidIn(all, row.AskedID)})
		}
	}
	h.Allergy = allergyOf(all, rows)
	return err
}

// allergyOf is yes as long as something on a list has not ended, or somebody said yes without a list and no answer endsIt. It is none only
// when the last answer is, of all files together. When a pharmacist ended all that the last one was about, somebody has to ask again.
func allergyOf(all []answered, rows []customerdb.ListAllergiesRow) Answer {
	isLeft, counts := false, map[int64]bool{} // for each answer with a list: whether something of it still counts
	for _, row := range rows {
		isLeft = isLeft || !row.IsEnded
		if row.AskedID != nil {
			counts[*row.AskedID] = counts[*row.AskedID] || !row.IsEnded
		}
	}
	yes := slices.DeleteFunc(slices.Clone(all), func(a answered) bool {
		isOn, hasList := counts[a.ID]
		return !a.IsYes || hasList && !isOn || !hasList && slices.ContainsFunc(all, func(b answered) bool { return endsIt(b, a) })
	})
	switch {
	case isLeft || len(yes) > 0:
		return Answer{Yes, newest(yes), isLastNo(all)}
	case isLastNo(all):
		return Answer{Is: None, Said: newest(all)}
	}
	return Answer{Is: NotAsked}
}

func (h *Health) readHealth(ctx context.Context, q *customerdb.Queries, files []int64) error {
	all, err := q.ListAsked(ctx, customerdb.ListAskedParams{Ids: files})
	if err != nil {
		return err
	}
	byTopic := map[string][]answered{}
	for _, a := range all {
		byTopic[a.About] = append(byTopic[a.About], a)
	}
	medicine := medicinesOf(byTopic["medicine"])
	delete(byTopic, "medicine")
	h.Conditions = map[string]Answer{}
	for topic, its := range byTopic {
		h.Conditions[topic] = conditionOf(its)
	}
	h.Medicine = answerOf(medicine)
	ids := make([]int64, len(medicine))
	for i, a := range medicine {
		ids[i] = a.ID
	}
	rows, err := q.ListMedicines(ctx, ids)
	for _, row := range rows {
		h.Medicines = append(h.Medicines, Drug{Ingredient: row.IngredientID, Text: row.RawText, Said: saidIn(medicine, &row.AskedID)})
	}
	return err
}

// medicinesOf are the last answer of each file, until somebody asks again after the merge, whichever file that is in.
func medicinesOf(all []answered) []answered {
	return slices.DeleteFunc(slices.Clone(all), func(a answered) bool {
		return slices.ContainsFunc(all, func(b answered) bool {
			return byTime(b, a) > 0 && isOfSame(b, a)
		})
	})
}

// conditionOf starts from the last answer of each file before the merge, and adds every later one, until one of those endsIt. A file that is alone has its last answer.
func conditionOf(all []answered) Answer {
	return answerOf(slices.DeleteFunc(slices.Clone(all), func(a answered) bool {
		return slices.ContainsFunc(all, func(b answered) bool {
			return b.CustomerID == a.CustomerID && byTime(b, a) > 0 && !isSinceMerge(b, b) ||
				endsIt(b, a)
		})
	}))
}

// endsIt: b says the opposite of a, later, and a pharmacist confirmed it. What one file said before the merge ends nothing of another.
func endsIt(b, a answered) bool {
	return b.IsYes != a.IsYes && b.IsConfirmed && b.AskedAt.Time.After(a.AskedAt.Time) && isOfSame(b, a)
}

// isOfSame: whoever answered b did so for the file of a too.
func isOfSame(b, a answered) bool { return b.CustomerID == a.CustomerID || isSinceMerge(b, a) }

// isSinceMerge: b was asked when the files of both already counted as one. Never of a file that is alone.
func isSinceMerge(b, a answered) bool {
	return a.MergedAt.Valid && b.MergedAt.Valid && b.AskedAt.Time.After(a.MergedAt.Time) && b.AskedAt.Time.After(b.MergedAt.Time)
}

// byTime has the later one as the greater. At the same time a yes is, as it does more harm to miss one.
func byTime(a, b answered) int {
	order := a.AskedAt.Time.Compare(b.AskedAt.Time)
	if order == 0 && a.IsYes != b.IsYes {
		if order = -1; a.IsYes {
			order = 1
		}
	}
	return order
}

func isLastNo(all []answered) bool { return len(all) > 0 && !slices.MaxFunc(all, byTime).IsYes }

// answerOf is yes when one of these is. The last answer of all files is always one of these.
func answerOf(stand []answered) Answer {
	yes := slices.DeleteFunc(slices.Clone(stand), func(a answered) bool { return !a.IsYes })
	switch {
	case len(stand) == 0:
		return Answer{Is: NotAsked}
	case len(yes) == 0:
		return Answer{Is: None, Said: newest(stand)}
	}
	return Answer{Yes, newest(yes), isLastNo(stand)}
}

func newest(all []answered) *Said {
	if len(all) == 0 {
		return nil
	}
	a := slices.MaxFunc(all, byTime)
	return &Said{a.AskedAt.Time, a.AskedBy, a.AskedAtShopID, a.IsConfirmed}
}

// saidIn is that answer. Nil when there is no id, or it came a moment after all was read.
func saidIn(all []answered, id *int64) *Said {
	return newest(slices.DeleteFunc(slices.Clone(all), func(a answered) bool { return id == nil || a.ID != *id }))
}
