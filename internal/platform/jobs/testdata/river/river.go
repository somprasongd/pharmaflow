// Package river hands SQL to River in every way the lint must refuse: River puts it into its own as it is.
// Go skips testdata. Only the test of gate/S34 lints it: each line marked "want" must be reported.
package river

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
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
	params.WhereClause = sql                                                        // want
	driver.GetListener(&riverdriver.GetListenenerParams{}).SetAfterConnectExec(sql) // want
}

var _ = throughRiver

type anyList interface {
	Where(string, ...river.NamedArgs) *river.JobListParams
}

func throughOurs(list anyList, sql string) {
	_ = list.Where(sql) // want
}

var _ = throughOurs
