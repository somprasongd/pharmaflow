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
	IsConflict bool  // somebody also said the opposite, and no pharmacist has decided. Yes counts until then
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

// hasConsent says whether the customer agreed that the shop keeps and uses this. Nobody can say so yet: issue 55 changes it here and nowhere else.
func hasConsent(context.Context, db.Reader, Files) (bool, error) { return false, nil }

type consent func(context.Context, db.Reader, Files) (bool, error)

func healthOf(ctx context.Context, tx *db.Tx, key pgtype.UUID, mayUse consent, about []org.Right) (out Health, err error) {
	if slices.Contains(about, org.ViewAllergies) {
		out.AllergiesUse, err = look(ctx, tx, key, mayUse, org.ViewAllergies, "allergies", out.readAllergies)
	}
	if err == nil && slices.Contains(about, org.ViewHealth) {
		out.HealthUse, err = look(ctx, tx, key, mayUse, org.ViewHealth, "health", out.readHealth)
	}
	if err != nil {
		return Health{}, err
	}
	return out, nil
}

// look reads only when they may, and after the log has who looks. name: what the log calls it.
func look(ctx context.Context, tx *db.Tx, key pgtype.UUID, mayUse consent, right org.Right, name string, read func(context.Context, *customerdb.Queries, []int64) error) (Use, error) {
	if err := org.LockRights(ctx, tx, right); errors.Is(err, org.ErrForbidden) {
		return NoRight, nil // also when there is no such file
	} else if err != nil {
		return "", err
	}
	files, err := FilesOf(ctx, tx, key)
	if err != nil {
		return "", err
	} else if len(files.IDs) == 0 {
		return "", errNoCustomer
	}
	if isUsable, err := mayUse(ctx, tx, files); err != nil || !isUsable {
		return NoConsent, err
	}
	q := customerdb.New(tx)
	if err := q.LogHealthOpened(ctx, customerdb.LogHealthOpenedParams{Ids: files.IDs, About: name}); err != nil {
		return "", err
	}
	return Usable, read(ctx, q, files.IDs)
}

type answered = customerdb.ListAskedRow

func (h *Health) readAllergies(ctx context.Context, q *customerdb.Queries, files []int64) error {
	all, err := q.ListAsked(ctx, customerdb.ListAskedParams{Ids: files, IsAllergy: true})
	if err != nil {
		return err
	}
	rows, err := q.ListAllergies(ctx, files)
	counts := map[int64]bool{} // for each answer with a list: whether something of it still counts
	for _, row := range rows {
		var when *Said
		if row.AskedID != nil {
			when = saidIn(all, *row.AskedID)
			counts[*row.AskedID] = counts[*row.AskedID] || !row.IsEnded
		}
		if !row.IsEnded {
			h.Allergies = append(h.Allergies, Drug{row.IngredientID, row.DrugGroup, row.RawText, when})
		}
	}
	// A pharmacist ended all that this answer was about. That is no "none": somebody has to ask again.
	h.Allergy = answerOf(slices.DeleteFunc(standing(all, true), func(a answered) bool {
		isLeft, hasList := counts[a.ID]
		return hasList && !isLeft
	}))
	if len(h.Allergies) > 0 && h.Allergy.Is != Yes { // whatever somebody said later
		h.Allergy = Answer{Yes, h.Allergies[0].Said, h.Allergy.Is == None}
	}
	return err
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
	medicine := standing(byTopic["medicine"], false)
	delete(byTopic, "medicine")
	h.Conditions = map[string]Answer{}
	for topic, its := range byTopic {
		h.Conditions[topic] = answerOf(standing(its, true))
	}
	h.Medicine = answerOf(medicine)
	ids := make([]int64, len(medicine))
	for i, a := range medicine {
		ids[i] = a.ID
	}
	rows, err := q.ListMedicines(ctx, ids)
	for _, row := range rows {
		h.Medicines = append(h.Medicines, Drug{Ingredient: row.IngredientID, Text: row.RawText, Said: saidIn(medicine, row.AskedID)})
	}
	return err
}

// standing are the answers about one thing that no later one took the place of, of all files together. all has the last one first. In one file the last one
// counts. That of another file counts too, until somebody asked again after the two were merged, and with mustConfirm a pharmacist confirmed that.
func standing(all []answered, mustConfirm bool) []answered {
	var out []answered
	for i, a := range all {
		if !slices.ContainsFunc(all[:i], func(later answered) bool {
			isAfter := func(merged pgtype.Timestamptz) bool { return !merged.Valid || later.AskedAt.Time.After(merged.Time) }
			return later.CustomerID == a.CustomerID || isAfter(later.MergedAt) && isAfter(a.MergedAt) && (later.IsConfirmed || !mustConfirm)
		}) {
			out = append(out, a)
		}
	}
	return out
}

// answerOf is yes when one of them is.
func answerOf(stand []answered) Answer {
	if len(stand) == 0 {
		return Answer{Is: NotAsked}
	}
	yes := slices.IndexFunc(stand, func(a answered) bool { return a.IsYes })
	if yes < 0 {
		return Answer{Is: None, Said: saidBy(stand[0])}
	}
	return Answer{Yes, saidBy(stand[yes]), slices.ContainsFunc(stand, func(a answered) bool { return !a.IsYes })}
}

func saidBy(a answered) *Said {
	return &Said{a.AskedAt.Time, a.AskedBy, a.AskedAtShopID, a.IsConfirmed}
}

// saidIn is that answer. Nil when it came a moment after all was read.
func saidIn(all []answered, id int64) *Said {
	if i := slices.IndexFunc(all, func(a answered) bool { return a.ID == id }); i >= 0 {
		return saidBy(all[i])
	}
	return nil
}
