package db_test

// What the tests of this package let through and what they forbid, apart from the tests, so that make verify
// shows every change here to the owner (gate/S29). Add no list like these anywhere else.

// change says what one version does on purpose to what a shop already has. With neither now, filled nor scale the
// table or column is gone or gets other values, and nothing looks at its old ones any more.
type change struct {
	why    string // always
	now    string // where the old values are now: a table as "schema.table", a column by its new name
	filled bool   // rows of a column that had no value may have one. Every other value is still compared
	scale  bool   // a numeric column has more or fewer decimals: 5.00 may be 5.0, and not 5.1
}

// changes has a change by the name before it, "schema.table" or "schema.table.column", under the version of its
// migration. It counts only for an upgrade over that version.
type changes map[int64]map[string]change

var changed = changes{}

type ownRule struct {
	why   string
	rules []string // all its policies, as rules below prints them, or one of these two
}

// What a table without a policy is.
const (
	nobodySees   = "closed: row security is on without a policy"
	everyoneSees = "open to all: row security is off"
)

// Tables without shop_id, and tables of payroll, that have another rule than ofLevel. A reviewer checks every line.
// customer.customer and customer.customer_access come here: another legal entity sees a row when the customer agreed
// (ADR 0028). So does payroll.payroll_rule, which is the same for everyone (everyoneSees).
var ownRules = map[string]ownRule{
	"org.organization": {"it is the group itself, and nobody changes it yet", []string{"r permissive {0} (id = ( SELECT org.organization() AS organization)) -"}},
	"org.legal_entity": {"it is the legal entity itself: one does not see the others of the group", []string{"r permissive {0} (id = ( SELECT org.legal_entity() AS legal_entity)) -"}},
	"org.shop":         {"it is the shop itself, so its id is what a transaction may read", []string{"r permissive {0} (id = ANY (( SELECT org.shops() AS shops)::bigint[])) -"}},
}

// Every table that says who owns a row but not which shop, those of payroll also when a row names a shop (ADR 0030),
// and the group itself. One with none of the three columns must be in untraced of the package audit (SYS-06/S6).
var sharedTables = `select c.oid::regclass::text as name, c.relrowsecurity as guarded, c.relispartition as part, l.level,
		` + filled("l.level || '_id'") + ` as owned,
		array(select concat_ws(' ', p.polcmd::text, case when p.polpermissive then 'permissive' else 'restrictive' end, p.polroles::text,
			coalesce(pg_get_expr(p.polqual, c.oid), '-'), coalesce(pg_get_expr(p.polwithcheck, c.oid), '-')) from pg_policy p where p.polrelid = c.oid order by p.polname) as rules
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
		cross join lateral (select coalesce(array_agg(a.attname::text), '{}') as names from pg_attribute a where a.attrelid = c.oid and not a.attisdropped
			and a.attname in ('shop_id', 'legal_entity_id', 'organization_id')) has
		cross join lateral (select case when n.nspname = 'payroll' or 'legal_entity_id' = any (has.names) then 'legal_entity' else 'organization' end as level) l
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and (n.nspname = 'payroll' or c.oid = 'org.organization'::regclass or has.names <> '{}' and 'shop_id' <> all (has.names))
	order by 1`

type door struct {
	hash string // of the whole function, so that a new version of it is read again
	why  string // what it shows, to whom, and the scenario that proves it
}

// Every function that runs as the owner: row security does not hold in it. Also one that the server may not call itself,
// because a trigger, an aggregate or another function may call it. A reviewer checks every line. An ordinary function
// that such a function calls runs as the owner too and is not listed, so a change there needs the same care.
var doors = map[string]door{
	"org.scope_of(bigint)": {"ba714faaa76302dee042eed892ad1ce37a6426046a0079f7236874f450f63f12",
		"shows the ids of the legal entity and the group of one shop, to set the scope (db/S1)"},
	"platform.add_entry(platform.audit_log)": {"01690dd26aa3f6210380369d76428e9b18af96bf6618df4bdba49549433d68a8",
		"adds the entry that platform.trace or platform.trace_event made, shows nothing, and the server may not call it (SYS-06/S1)"},
	"platform.trace()": {"81014d3b6357983b88469df1c1255067ea8f51902f0abdeefabb10aa9b023c5f",
		"adds an entry for the row that changes and shows nothing (SYS-06/S3)"},
	"platform.trace_event(text,text,text,bigint)": {"1e2ae5a6c5c25a79cf1b09cc06d29bb97ccc7ab19df467c096200fb6d4a49121",
		"adds an entry for the shop of the transaction and shows nothing (SYS-06/S9)"},
}

const doorsNow = `select p.oid::regprocedure::text || ' ' || encode(sha256(convert_to(pg_get_functiondef(p.oid), 'UTF8')), 'hex') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prosecdef`

// A table outside payroll where a row may have no shop, also when it is a part of another. With the two policies of
// db/S18 the server would not see such a row and nothing would say so, and a wider policy would show it to every shop.
// So the server has no right there.
var reachable = `with mixed as (select c.oid, c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'payroll')
			and exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped) and not ` + filled("'shop_id'") + `)
	select name || ': the server would miss the rows without a shop, and not say so. Write in the migration: alter table ' || name ||
		' alter column shop_id set not null; or: revoke all on ' || name || ' from pharmaflow_app; and let functions of the owner read and write it (docs/design/12-api-design.md section 9)'
	from mixed where has_table_privilege('pharmaflow_app', oid, 'select, insert, update, delete, truncate, references, trigger, maintain')
		or has_any_column_privilege('pharmaflow_app', oid, 'select, insert, update, references') order by 1`
