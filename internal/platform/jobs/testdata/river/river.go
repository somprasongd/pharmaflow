// Package river hands SQL to River in every way the lint must refuse: River puts it into its own as it is.
// Go skips testdata. Only the test of gate/S34 lints it: each line marked "want" must be reported.
//
// Read in River v0.51.3: everything that river, riverdriver, riverpgxv5, rivershared and rivermigrate export and that
// takes SQL, or a name that goes into SQL without quotes. The test fails with another version in go.mod: then read
// the new one, add what is new here and in .golangci.yml, and write its number above. River itself puts quotes around
// Schema and Index, except in ColumnExists. Every other text goes to PostgreSQL apart from the SQL. Its packages for
// tests, such as riverdbtest, are not read: the lint does not look at tests.
package river

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivershared/sqlctemplate"
)

type (
	wrappedExecutor struct{ riverdriver.Executor }
	wrappedList     struct{ *river.JobListParams }
)

func throughRiver(ctx context.Context, tx pgx.Tx, driver *riverpgxv5.Driver, list *river.JobListParams, sql string) {
	_ = list.Where(sql)                                                       // want
	_ = river.NewJobListParams().First(5).Where(sql, river.NamedArgs{"a": 1}) // want
	_ = wrappedList{list}.Where(sql)                                          // want
	where := list.Where                                                       // want
	_ = where(sql)
	exec := driver.UnwrapExecutor(tx)
	_ = exec.Exec(ctx, sql)                                                        // want
	_ = exec.QueryRow(ctx, sql).Scan(nil)                                          // want
	_ = wrappedExecutor{exec}.Exec(ctx, sql)                                       // want
	_, _ = exec.JobList(ctx, &riverdriver.JobListParams{Max: 1, WhereClause: sql}) // want
	params := riverdriver.JobListParams{}
	params.WhereClause = sql                                                                     // want
	params.OrderByClause = sql                                                                   // want
	_, _ = exec.JobDeleteMany(ctx, &riverdriver.JobDeleteManyParams{Max: 1, OrderByClause: sql}) // want
	_ = exec.TableTruncate(ctx, &riverdriver.TableTruncateParams{Table: []string{sql}})          // want
	_, _ = exec.ColumnExists(ctx, &riverdriver.ColumnExistsParams{Schema: sql})                  // want
	listener := driver.GetListener(&riverdriver.GetListenenerParams{Schema: sql})
	listener.SetAfterConnectExec(sql)                                                                        // want
	_ = listener.Listen(ctx, sql)                                                                            // want
	_ = listener.Unlisten(ctx, sql)                                                                          // want
	_, _, _ = driver.SQLFragmentColumnIn(sql, 1)                                                             // want
	_, _, _ = driver.SQLFragmentColumnContainsAny(sql, sql, nil)                                             // want
	_ = sqlctemplate.WithReplacements(ctx, map[string]sqlctemplate.Replacement{"schema": {Value: sql}}, nil) // want
}

var _ = throughRiver

type anyList interface {
	Where(string, ...river.NamedArgs) *river.JobListParams
}

type anyExecutor interface {
	TableTruncate(context.Context, *riverdriver.TableTruncateParams) error
	ColumnExists(context.Context, *riverdriver.ColumnExistsParams) (bool, error)
}

func throughOurs(ctx context.Context, list anyList, exec anyExecutor, sql string) {
	_ = list.Where(sql)                                                                 // want
	_ = exec.TableTruncate(ctx, &riverdriver.TableTruncateParams{Table: []string{sql}}) // want
	_, _ = exec.ColumnExists(ctx, &riverdriver.ColumnExistsParams{Schema: sql})         // want
}

var _ = throughOurs
