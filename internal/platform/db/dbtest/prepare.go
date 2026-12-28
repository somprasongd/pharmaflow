package dbtest

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// others: what is in a database and was not made by the owner of our tables, or by an extension.
const others = `with thing as (
	select oid, relowner as owner, relnamespace as space, relname as name from pg_class where relkind not in ('i', 'I')
	union all select oid, proowner, pronamespace, proname from pg_proc
	union all select oid, typowner, typnamespace, typname from pg_type where typrelid = 0 and typelem = 0
	union all select oid, nspowner, oid, nspname from pg_namespace where nspname <> 'public'
)
select s.nspname || '.' || t.name from thing t join pg_namespace s on s.oid = t.space
where s.nspname !~ '^pg_' and s.nspname <> 'information_schema' and pg_get_userbyid(t.owner) <> 'pharmaflow_owner'
	and not exists (select from pg_depend d where d.objid = t.oid and d.deptype = 'e')
order by 1 limit 5`

// Prepare makes the database of make dev, or takes the one that is there. It changes nothing in a database that
// something else uses, or that PostgreSQL copies new ones from. For development only.
func Prepare(ctx context.Context, url, name string) error {
	if name == "template0" || name == "template1" {
		return fmt.Errorf("ฐาน %s เป็นแม่แบบของ PostgreSQL ยังไม่ได้แก้อะไร ให้ใช้ชื่ออื่น", name)
	}
	err := Create(ctx, url, pgx.Identifier{name}.Sanitize())
	if pg, ok := errors.AsType[*pgconn.PgError](err); !ok || pg.Code != "42P04" { // it exists already
		return err
	}
	conf, err := pgx.ParseConfig(url)
	if err != nil {
		return err
	}
	conf.Database = name
	conn, err := pgx.ConnectConfig(ctx, conf)
	if err != nil {
		return err
	}
	rows, _ := conn.Query(ctx, others) // CollectRows gives the error
	found, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err := errors.Join(err, conn.Close(ctx)); err != nil {
		return err
	}
	if len(found) > 0 {
		return fmt.Errorf("ฐาน %s มีของที่โปรแกรมนี้ไม่ได้สร้าง เช่น %s ยังไม่ได้แก้อะไรในฐานนั้น ให้ใช้ชื่ออื่น", name, strings.Join(found, ", "))
	}
	return nil
}
