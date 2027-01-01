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
	"org.legal_entity": {"it is the legal entity itself: one does not see or change the others of the group", []string{"w permissive {0} (id = ( SELECT org.legal_entity() AS legal_entity)) -", "r permissive {0} (id = ( SELECT org.legal_entity() AS legal_entity)) -"}},
	"org.shop":         {"it is the shop itself, so its id is what a transaction may read, and only its own shop may change", []string{"w permissive {0} ((id = org.shop()) AND (id = ANY (( SELECT org.shops() AS shops)::bigint[]))) -", "r permissive {0} (id = ANY (( SELECT org.shops() AS shops)::bigint[])) -"}},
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
	"catalog.find_products(text[])": {"ead7886daf740687df30ac3034d54c194a90a7bcd0d8b63aff9a23aea98baf35",
		"only the numbers of the products of the group of this transaction that have the words. The caller reads the products under row security (PRD-01/S13)"},
	"catalog.has_reorder_point(bigint)": {"8f668ea11f89c62e61c806b8e60858846caad08ab65a263da57607189a83800f",
		"only yes or no: whether any shop of the group of this transaction has a reorder point for a product. Not which shop, and always no for a product of another group (PRD-01/S16)"},
	"catalog.has_price(bigint)": {"cea1c2086452b26aeefd098a8b9b8e80837b9c871417f0055640c1c3f23d2c13",
		"only yes or no: whether any shop of the group of this transaction has a price for a product, now or for later. Not which shop and not how much, and always no for a product of another group (PRD-08/S16)"},
	"stock.has_moved(bigint)": {"572261e27d5dcfec0d2f13a9630d3b3b391000c62a5784d5d87df9294d907afb",
		"only yes or no: whether any shop of the group of this transaction ever had a lot or a backorder of a product. Not which shop and not how many, and always no for a product of another group (BUY-01/S17, BUY-04/S7)"},
	"catalog.shops_not_ready(bigint,bigint)": {"65e2221b841dd62a72b402462fb2b9d63cee8c75013ebabe0d0022beec138149",
		"the numbers of the shops of the group of this transaction that sell a product but not that unit of another one, only of shops that the person may enter today, and 0 for the others together. Not the price, and none for a product of another group (POS-03/S159)"},
	"stock.had_lot(bigint)": {"aa6a5b6db65c8847188115d974f1af9a7f28b8072c9a2cd2dafd60ea68ca47e4",
		"only yes or no: whether any shop of the group of this transaction ever had a lot of a product. Not which shop and not how many, and always no for a product of another group (POS-03/S157)"},
	"org.scope_of(bigint)": {"ba714faaa76302dee042eed892ad1ce37a6426046a0079f7236874f450f63f12",
		"shows the ids of the legal entity and the group of one shop, to set the scope (db/S1)"},
	"org.shops_of(bigint)": {"e64203e74732ae4ffbed5d46f97a6a52bcfba5abac99febac604a6d80303987e",
		"shows the ids of the shops that one staff member may enter today, to choose the scope (SYS-02/S10)"},
	"org.owns_other_shops_of(bigint)": {"8f878b0863d3bf01754279a48c606c917b6c1a309dec56740adda02e37c8a409",
		"says yes or no: whether the one who works owns and may manage every other shop of a staff member for as long as that one works there, and no without a scope (SYS-02/S16, S21)"},
	"org.keep_owner()": {"860726525c225063f50d7de7f9817f0a35c83c07209cd881e4ad36a77dded923",
		"refuses the change that takes the last owner of a shop, shows nothing, and the server may not call it (SYS-02/S14)"},
	"org.keep_name()": {"5cd1a3dbf65f3806bbd600a2909f7daa412c93f742a1108e1431758964d21f7f",
		"refuses a second active person with the same name in a shop where both still work, shows only that, and the server may not call it (SYS-02/S20)"},
	"org.keep_old_name()": {"2d56a13aa25630c1600c623ec93c748de5c203f83c9fc14f26f59ef20de60fd6",
		"keeps the old name and licence number of the row that changed, shows nothing, and the server may not call it (SYS-02/S25)"},
	"org.keep_old_entity()": {"4e3ef19af226e16e024f33431236e525fc27832a46546ea81d241d67b9681543",
		"keeps the old name and tax number of the row that changed, shows nothing, and the server may not call it (SYS-01/S10)"},
	"org.other_shops()": {"5ae00c46401a2503eda583f05cad115af77432c02246dccaf00e255586d36fc6",
		"shows how many other shops the legal entity of the transaction has, and whether the one who works owns and may manage them all. None and no without a scope (SYS-01/S7)"},
	"org.devices_added(bigint,integer)": {"a5e1f1aba1b35349989e28932e9d9ee7e71f42c82e16f7d568268b552bfc9c18",
		"shows how many devices one person of the group added in 24 hours, in every shop, and when there is room for one more, but not where. None without a scope (SYS-05/S12)"},
	"org.keep_account()": {"76a5d370e8d5b600612537a6beb6fe94ba8ef7ed980f427d786f5b2ee340a609",
		"refuses the change that takes the last owner with an account from a shop, shows nothing, and the server may not call it (SYS-03/S9)"},
	"org.end_unlocks()": {"8a324f8468a1be3908a48a0e8951d2a503afb050e254003f8c153a03ec7f6ce9",
		"locks what a person has open, also in other shops, after a new PIN, another role or closing them, shows nothing, and the server may not call it (SYS-03/S35)"},
	"org.is_revoked(bytea)": {"446ec7b1b378fcc141e25cb83f90738d7e7f7669ac1a1661aa2590b9daafc9b1",
		"only yes or no, to who has the secret of a session: whether its device was revoked. Not which device or shop (BIL-01/S21)"},
	"org.session_of(bytea)": {"f4d82d6740a392543651a62ca79abe3f938b3a1e0b8c70a4cf5a25d6d360017e",
		"shows the ids of the shop, device and person of one session, to whoever has the hash of its token, and ends who worked there when the screen has to be locked. It is asked before there is a shop (SYS-03/S8, S13, S14, S26, S34, S39)"},
	"org.begin_password(text,bytea,bytea)": {"b1c7d998fc9e78778f0c96020efa339f5ad39c951ca2ab5041c080f9150f6db8",
		"shows the password hash of one login name, whose it is and how often it was tried wrong. It adds a note when the clock went back. It is asked before there is a shop, and no table gives it to the server. Who owns no shop now has no hash. A browser whose session has ended counts alone, for the owner of that session (SYS-03/S5, S6, S26, S34, S40, S68)"},
	"org.end_password(bytea,bigint,bigint,boolean)": {"2cdb82a364b5c78c58af17399aa330b7845491ffe2fa41b7ea38a57878f8bb32",
		"adds how one password ended, removes those of names that nobody has and old notes about the clock when they cannot count any more, and shows nothing (SYS-03/S6, S34, S40)"},
	"org.is_password(bigint,text)": {"8f18322b83c060289de4db98f65867c873af4a3ed55b50a6759bc3c85159698c",
		"says yes or no to whoever has a password hash: whether it is the one of this owner now. Only of the group of the transaction, and no without a scope (SYS-03/S75, S76)"},
	"org.change_password(bigint,text,text)": {"ace299a2d3c81fdc35459bacd10172b0d0f5dbb510795f01dcdda59e180993a8",
		"gives one owner of the group of the transaction, also of another shop, a new password hash, only to whoever has the one of now, ends the unused codes for a PIN that this owner made, and shows nothing. The server asks for the right of the person and that the owner is one of this shop (SYS-03/S73, S75, S76)"},
	"org.pins_of(bigint)": {"4d4dacffe2b13bd688fe2faa2955a8b70a3b573a4d59fc8b83d5db491b531aa0",
		"shows the PIN hashes of one person who works in the shop of the transaction today, and none without a shop (SYS-03/S26)"},
	"org.pin_hints()": {"5314589b1ffa13478e4c5baf8217fce16bbf3ecddc873183eafb094252748828",
		"shows 8 bits of the PIN of now, and their salt, of everybody who works in the shop of the transaction today, to find a typing mistake. No hash, nothing of a PIN from before, and none without a shop (OFF-01/S169, S174)"},
	"org.keep_pin_key(bytea,bytea)": {"372e19cc8bf2337f322ed506f918259432e640e1c9a9f3b76427572db7152fab",
		"adds a key that seals PINs for the legal entity of the transaction when it has none that is good, ends the one before, and shows nothing. Without a scope it does nothing (OFF-01/S172, S173, S174)"},
	"org.pin_key_secret(uuid)": {"945abbb3e060932619ed717e5aefc6ed5f33b637481a5d2a3380b93ed5265afc",
		"shows the secret half of one key, to open a PIN that a till sealed: only of the legal entity of the transaction, until 60 days after it was replaced, and none without a scope. No table gives it to the server (OFF-01/S172, S174, S176)"},
	"org.forget_pin_keys()": {"b444fca59eb0aa7ce7cd488d7e6095bfab30f4eefc004be4a288d997e62c6ada",
		"removes the secret half of the keys of every legal entity that were replaced 60 days ago, or by a clock that ran ahead and more than 60 days ago, and shows nothing. A job asks it, so there is no scope (OFF-01/S172, S173)"},
	"org.pins_waiting()": {"99ab4125ade4fc88e7fae7abe676788c0a1e39d989659104817a840c94103414",
		"shows the ids of the shop, device and person of every PIN of an offline unlock or an approval that waits for the end of a pause, in every shop, and not the PIN. A job asks it, so there is no scope, and checks each one in its own shop (OFF-01/S201)"},
	"org.pin_code_of(bigint)": {"ba6cc9e6b70f5891f5b003b0783fe34c57af36ecd0fc850c80f5a52383171dc5",
		"shows the hash of the code that such a person can still use, and none without a shop. Whoever ends the code waits for the transaction (SYS-03/S21, S26, S75)"},
	"org.create_first_shop(text,text,text,text,text,text)": {"ca8256a3c7d28d2932eeb49dccc76150a426a9ba2ca3c1a9035e04812321107b",
		"makes the group, its shop and its owner in an empty database, refuses when there is a group, and shows only the id of the new shop (SYS-03/S31, S32)"},
	"customer.keep_old_customer()": {"ddbc96690cf54fa9dc08dd85bfa0edaa93d9309619f339c59b198a3302c41a16",
		"nothing, it is a trigger: writes the name and phone that a customer had into customer.customer_change, for the legal entity of that customer, and the server cannot write there (CUS-01/S9, CUS-01/S16, CUS-01/S18)"},
	"purchase.keep_old_supplier()": {"73c76b4d1e48fd80c2cf0e2315ab93ebcf85ccd302c18699de7452933bb8a3d7",
		"keeps the old name, tax number, phone, contact and address of the row that changed, shows nothing, and the server may not call it (BUY-03/S16)"},
	"stock.apply_movement()": {"7bdcd21a5f74205fdf0ac32a581a69730608817748b9f24c3da20b1da09c0b80",
		"adds a movement that the server wrote to the balance of its own lot, refuses less than nothing, shows nothing, and the server may not call it (STK-01/S9, STK-02/S2, S3)"},
	"stock.count_left()": {"6b58480a582e0b8b91c65d119ffa4cbf2b6f4aa184198a8cffde815f3d01c778",
		"counts what still waits of one backorder of the shop of the transaction, from a row that the server just added to it, refuses less than nothing and more than what somebody ended of that backorder, shows nothing, and the server may not call it (BUY-04/S8, S12, S97)"},
	"stock.correct_lot()": {"313f131512b16fe000e2a415494573ad26d8010358c6053172714132cade2ea0",
		"writes the number and dates of a correction that the server added to the lot of its own shop, keeps who is signed in and what was there before in the same row, refuses a version out of turn, shows nothing, and the server may not call it (STK-11/S11)"},
	"platform.add_entry(platform.audit_log)": {"01690dd26aa3f6210380369d76428e9b18af96bf6618df4bdba49549433d68a8",
		"adds the entry that platform.trace or platform.trace_event made, shows nothing, and the server may not call it (SYS-06/S1)"},
	"platform.add_file(bigint,text,text,text,bigint,bytea)": {"f2dd7fec033700bb98d749344d45cada76a491ed5c7c91303f2d6d000e8b8a43",
		"adds the row of a file to the shop of the scope, or that of the picture of a product to its group, in place of a claim of the same shop, and shows only its number, or null when there is no such claim now. It holds the name of the file and refuses without a value (files/S18, S26, S28, S32, S35, PRD-01/S48)"},
	"platform.claim_file(text)": {"e4158418282a6562f16f514adf9b103bb5b57901cacb23d93f82ce49e61a3e1e",
		"claims the name of a file for the shop of the scope and shows only the number of the claim, which nobody can guess. It forgets since when the file had no row. Null: the file is being removed (files/S28, S31, S35, S45)"},
	"platform.claim_removal(text)": {"6dec6063425b36552d4dc40a816d09433b97e13ba6d4c6d403d2438832ab30fc",
		"claims the name of a file for its removal. In the scope of a shop always null. Without one, null says that a row of any shop has it, that somebody stores it, that it was not without a row for long enough, by comparisons since the last restore and up to the last one, that this one gives a reason against it, or that 100 are gone after it (files/S30, S31, S35, S42, S43)"},
	"platform.file_removed(bigint)": {"47d7a60d6c59fa85509b1a410d649a75bd5dbf3fd7a864d942330d74e25566c0",
		"ends the claim of a file that is gone, counts it, and adds an entry to the audit log of each group that had it. Shows nothing, and does nothing in the scope of a shop (files/S35, S42, S44)"},
	"platform.files_to_remove()": {"f926264326f7255282c93342b871dd146f53f7e453f0f7d173e10f64b3a2d3df",
		"shows the weekly job the names of the files that may go now, which no row of any shop has, and nothing in the scope of a shop (files/S35, S42, S43)"},
	"platform.forget_files(timestamp with time zone)": {"fa46ff32e06bf62c142daed8bbc6e0338030af7742af2c6acddf3802e1940f90",
		"forgets since when files that are gone had no row, or all files, and shows nothing. In the scope of a shop it does nothing (files/S35, S45, S48)"},
	"platform.files_to_check(bigint)": {"d39adeabf1942506d3aaccb6b73b4546edf38f31d2180c4d313e4b42b9156a47",
		"shows the numbers and names of the files of all shops to the weekly job, without kind or key, and nothing in the scope of a shop (files/S35, S38)"},
	"platform.note_files(text[],timestamp with time zone[],timestamp with time zone,uuid)": {"3715c0ef19550e14c6766eac8c94cfa0f1bfa87bad211908fdca49cb43d303b5",
		"remembers which of these names no row of any shop has, and shows how many, to the weekly job. In the scope of a shop it does nothing and says 0 (files/S35, S38, S41)"},
	"platform.end_removal(bigint)": {"4093709d02dc80c7d56e4c7e0c0d263b1c4625466e10641a65af3d584c8f150a",
		"gives up the claim of a file that is gone, and shows nothing (files/S30, S31)"},
	"platform.drop_file(bigint)": {"171c5a9a96bfb4be56570f90b72ba8f29adf05a13ebf11fbc974c3c1aaf36e9c",
		"lets a logo of the shop of the scope, or the picture of a product of its group, go, so that nobody opens it, and shows nothing. No other kind, no logo of another shop, and nothing of another group (SYS-01/S23, S24, PRD-01/S57)"},
	"platform.files_added(text)": {"617a6cd0dcf71a835e81082a23e7ab9aa1b60d9f71b1745eb9316188f10437a6",
		"shows how many files of one kind the shop of the scope and the one who works there added in a day, and how long until there are fewer. Only numbers (SYS-01/S27)"},
	"platform.same_picture(bigint,text)": {"b96e9e6699c72b67b449962991e2555407af2fc30f14215813bb12279df478e6",
		"yes or no, and only about the picture of a product of the group of the transaction, also one that was let go: whether it has the content that the caller has in hand (PRD-01/S92)"},
	"platform.pictures_added()": {"a19680c9acd49c87e41ca330b35e782d0072c9b0ecae89f97e855c5fe5bbe61e",
		"shows how many pictures of products the group of the scope added in a day, and how long until there are fewer. Only numbers, and 0 without a scope (PRD-01/S59)"},
	"platform.files_let_go()": {"c4de25b1d273ce35ced7ea6e56c68c666a4a0185cdb76393d316483bcec2b736",
		"shows the weekly job how many of the files without a row had one before. Only a number, and none in the scope of a shop (files/S43)"},
	"platform.open_file(bigint,text)": {"3d6528d42ed42eb425b922ec9cd49f034a3bb40d9421dbfbe9c75139e7114ed9",
		"shows where one file is, with its key, to the shops that it belongs to, by number and kind. The server asks for the right of the person, because this does not know it (files/S21, S22)"},
	"platform.shop_trace(jsonb,text[],timestamp with time zone,timestamp with time zone,bigint,text[],timestamp with time zone,integer,integer)": {"ac23333717f0095443499137d7dabe56487149e753b64caafc0b9073cee16d77",
		"shows entries of the audit log of the shop of the scope, and none without a shop. A save with anything that the server did not list, or about customers, care or wages, is left out whole. Of a person also the returns that name them, with the same rules (BIL-03/S90). The server asks for the right of the person (SYS-06/S26, S27, S28, S30)"},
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

// filled is SQL that is true when every row of table c has a value in the column. attnotnull alone is not enough: with
// "not valid" PostgreSQL does not look at the rows that were already there.
func filled(column string) string {
	return `exists (select from pg_attribute a join pg_constraint o on o.conrelid = a.attrelid and o.contype = 'n' and o.conkey = array[a.attnum] and o.convalidated
		where a.attrelid = c.oid and a.attname = ` + column + ` and a.attnotnull)`
}

// The mistakes of db/S11, each with what finds it.
const noRowSecurity = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and not c.relrowsecurity
	and exists (select from pg_attribute a where a.attrelid = c.oid and not a.attisdropped
		and (a.attname in ('shop_id', 'legal_entity_id', 'organization_id') or n.nspname = 'org'))
	order by 1`
const openPolicy = `select schemaname || '.' || tablename from pg_policies where 'true' in (qual, with_check) order by 1`
const readsAsOwner = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
	and (c.relkind = 'm' or c.relkind = 'v' and not coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false))
	order by 1`
const emptied = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
	and has_table_privilege('pharmaflow_app', c.oid, 'truncate') order by 1` // row security does not stop it
const homeless = `select schemaname || '.' || tablename from pg_tables
	where schemaname = 'public' and tablename <> 'goose_db_version' order by 1`
const callable = `select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prosecdef
	and (p.proacl is null or exists (select from aclexplode(p.proacl) where grantee = 0)
		or not coalesce(p.proconfig::text, '') like '%search_path=%')
	order by 1`

// The two policies of docs/design/12-api-design.md section 9, as PostgreSQL prints them.
const (
	mayRead  = "(shop_id = ANY (( SELECT org.shops() AS shops)::bigint[]))"
	mayWrite = "((shop_id = org.shop()) AND " + mayRead + ")"
)

// mixed finds each policy of a table with shop_id that is not one of the two. Without any policy nobody sees
// a row. The tables of payroll follow the legal entity.
const mixed = `select c.oid::regclass || ' ' || p.polname from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
	where n.nspname <> 'payroll' and exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped)
		and not (p.polpermissive and case p.polcmd
			when 'r' then pg_get_expr(p.polqual, c.oid) = '` + mayRead + `'
			when 'a' then pg_get_expr(p.polwithcheck, c.oid) = '` + mayWrite + `'
			when 'w' then pg_get_expr(p.polqual, c.oid) = '` + mayWrite + `' and coalesce(pg_get_expr(p.polwithcheck, c.oid), '` + mayWrite + `') = '` + mayWrite + `'
			when 'd' then pg_get_expr(p.polqual, c.oid) = '` + mayWrite + `'
			else false end) -- one policy for everything
	order by 1`

// inexact finds the columns of db/S16. A view may use timestamp: a report needs the Thai day of a timestamptz.
// It follows each column into arrays, domains, ranges and composite types.
const inexact = `with recursive part (tab, kind, col, typ) as (
		select c.oid, c.relkind, a.attname, a.atttypid from pg_class c join pg_namespace n on n.oid = c.relnamespace
			join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
		where c.relkind in ('r', 'p', 'v', 'm') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
			and c.oid <> 'public.goose_db_version'::regclass -- made by goose, with a timestamp
		union
		select p.tab, p.kind, p.col, i.typ from part p join pg_type t on t.oid = p.typ cross join lateral (
			select t.typelem union all select t.typbasetype
			union all select r.rngsubtype from pg_range r where t.oid in (r.rngtypid, r.rngmultitypid)
			union all select a.atttypid from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped
		) i (typ) where i.typ <> 0
	)
	select distinct tab::regclass || '.' || col from part
	where typ in ('real'::regtype, 'double precision'::regtype, 'money'::regtype,
			'path'::regtype, 'polygon'::regtype, 'circle'::regtype) -- PostgreSQL does not say what these are made of
		or kind in ('r', 'p') and typ in ('timestamp'::regtype, 'time'::regtype, 'timetz'::regtype)
	order by 1`

// compared are the tables whose values an upgrade must keep (db/S17).
const compared = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and not c.relispartition and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and c.oid <> 'public.goose_db_version'::regclass`
