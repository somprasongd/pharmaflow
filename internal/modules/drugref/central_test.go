package drugref_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// all returns the first column of every row.
func all[T any](t *testing.T, pool *pgxpool.Pool, sql string) []T {
	t.Helper()
	rows, err := pool.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	values, err := pgx.CollectRows(rows, pgx.RowTo[T])
	if err != nil {
		t.Fatal(err)
	}
	return values
}

const centralTables = "select oid::regclass::text from pg_class where relnamespace = 'drugref'::regnamespace and relkind = 'r' order by 1"

func TestServerOnlyReadsCentralData(t *testing.T) {
	d := dbtest.New(t)
	tables := all[string](t, d.Owner, centralTables)
	if len(tables) == 0 {
		t.Fatal("no tables")
	}
	for _, table := range tables {
		if _, err := d.App.Exec(t.Context(), "select from "+table+" limit 1"); err != nil {
			t.Errorf("OPS-06/S17 %s cannot be read: %v", table, err)
		}
		for _, change := range []string{"insert into %s default values", "delete from %s", "truncate %s"} {
			if _, err := d.App.Exec(t.Context(), fmt.Sprintf(change, table)); err == nil || !strings.Contains(err.Error(), "permission denied") {
				t.Errorf("OPS-06/S17 "+change+": got %v, want permission denied", table, err)
			}
		}
	}
	if found := all[string](t, d.Owner, `select c.oid::regclass || '.' || a.attname from pg_class c join pg_attribute a on a.attrelid = c.oid
		where relnamespace = 'drugref'::regnamespace and relkind = 'r' and attnum > 0 and not attisdropped and has_column_privilege('pharmaflow_app', c.oid, attnum, 'update')`); len(found) != 0 {
		t.Errorf("OPS-06/S17 the server may update %v", found)
	}
}

func TestFirstCentralData(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	for table, want := range map[string]int64{
		"release where version = 1": 1, "document": 1766, "strength_unit": 13, "unit_name": 27, "dosage_form": 42, "item_category": 37, "ingredient where code <= 'ING-00798'": 798,
		"content": 2588, "content_revision": 2588, "content_change": 2588, "revision_document": 1622 + 3277 + 4445,
		"phrase": 72, "language": 11, "phrase_translation": 72 * 11, "label": 985, "label_line": 2636, "label_target": 1646,
		"warning_topic": 46, "warning": 351, "warning_ingredient": 2184, "warning_gap": 5676, "interaction": 316, "interaction_pair": 3063, "interaction_gap where ingredient_id in (select id from drugref.ingredient where code <= 'ING-00798')": 925,
		"legal_class": 10, "legal_item": 131, "legal_rule": 864, "legal_exception": 25,
	} {
		if got := all[int64](t, d.Owner, "select count(*) from drugref."+table)[0]; got != want {
			t.Errorf("OPS-06/S18 %s has %d rows, want %d", table, got, want)
		}
	}
	for _, c := range []struct{ name, wrong string }{
		{"OPS-06/S18 without a revision of release 1", `select code from drugref.content c where not exists (select from drugref.content_revision r join drugref.release v on v.id = r.release_id where r.id = c.current_revision_id and v.version = 1)
			or not exists (select from drugref.content_change h where h.content_id = c.id and h.change = 'new')`},
		{"OPS-06/S18 a revision that says nothing", `select r.id::text from drugref.content_revision r where not exists (select from drugref.phrase x where x.revision_id = r.id) and not exists (select from drugref.legal_rule x where x.revision_id = r.id)
			and not exists (select from drugref.label_line x where x.revision_id = r.id) and not exists (select from drugref.warning_ingredient x where x.revision_id = r.id) and not exists (select from drugref.interaction_pair x where x.revision_id = r.id)`},
		{"OPS-06/S19 a dose without a document, or a document without a dose", `select name_th from drugref.label l where (dose_source = 'document') and (not exists (select from drugref.revision_document o where o.revision_id = l.revision_id)
			or not exists (select from drugref.label_line n where n.revision_id = l.revision_id and field in ('dose', 'frequency')) and l.how_to_use_th is null)`},
		{"OPS-06/S19 a dose line on a label that has no document for it", `select name_th from drugref.label l where dose_source <> 'document' and exists (select from drugref.label_line n where n.revision_id = l.revision_id and field = 'dose')`},
		{"OPS-06/S19 says that somebody checked it", `select x from (select concat_ws(' ', source, note_th) from drugref.content_revision union all select text_th from drugref.label_line where text_th is not null
			union all select concat_ws(' ', used_for_th, how_to_use_th, warnings_th, notice_th, legal_basis_th) from drugref.label) v (x) where x ~ '(^|[^อ])(เภสัชกร|แพทย์|ผู้เชี่ยวชาญ|คน)[^ ]{0,12}(ตรวจ|รับรอง|ยืนยัน)แล้ว($|[^ว])|(ตรวจ|รับรอง|ยืนยัน)(โดย|แล้วโดย)(เภสัชกร|แพทย์)'`},
		{"OPS-06/S22 a dose that differs by age, and does not say whose it is", `select c.code || ' ' || l.name_th from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id
			where l.audience = 'any' and num_nonnulls(l.min_age_months, l.max_age_months) = 0 and l.how_to_use_th ~ '[0-9] *(ปี|เดือน)(ขึ้นไป|[^ก-๙]| )*|ผู้ใหญ่|เด็ก' and exists (select from drugref.label_line n where n.revision_id = l.revision_id and field = 'dose')
			-- where to put it and for how long differ by age here, not how much. Or months of treatment, not of age.
			and c.code not in ('LBL-00320', 'LBL-00414', 'LBL-00549')`},
		{"OPS-06/S22 a long-acting label on a plain tablet", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id join drugref.label_target g on g.revision_id = l.revision_id
			where l.form_th ~ 'ออกฤทธิ์นาน' and g.formula ~ '^(tablet|capsule)[|]' and c.code <> 'LBL-00253' -- that one names the plain tablet too`},
		{"OPS-06/S22 a label for the skin on a drug to swallow", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id join drugref.label_target g on g.revision_id = l.revision_id
			where split_part(g.formula, '|', 2) = 'oral' and concat_ws(' ', l.warnings_th, (select string_agg(n.text_th, ' ') from drugref.label_line n where n.revision_id = l.revision_id)) ~ 'ใช้ภายนอก|ห้ามกิน($|[ ,.]|\n)' and l.form_th !~ '^(ยาเม็ด|ยาน้ำเชื่อม|แคปซูล|ยาน้ำ|เม็ด)'`},
		{"OPS-06/S22 words that no document says, without the mark", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id join drugref.content_revision r on r.id = l.revision_id
			where l.has_unsourced <> (coalesce(r.note_th ~ 'ร่าง($|[^กน])|ตามแบบทั่วไป|จากหลักทั่วไป|อยากอาหารไม่มีในเอกสาร', false) or not exists (select from drugref.revision_document o where o.revision_id = l.revision_id))`},
		{"OPS-06/S23 an age in the note or the warnings that the label does not have", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id join drugref.content_revision r on r.id = l.revision_id
			where l.audience = 'any' and num_nonnulls(l.min_age_months, l.max_age_months) = 0 and r.note_th ~ 'ขนาดสำหรับผู้ใหญ่|สำหรับอายุ [0-9]+ ปีขึ้นไป'
			union all select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id, lateral regexp_matches(l.warnings_th, '(?:ห้าม|ไม่)ใช้ใน(?:เด็ก|ทารก|ผู้|คน)(?:อายุ)?ต่ำกว่า ([0-9]+) (ปี|เดือน)', 'g') m
			where (l.audience <> 'adult' or l.min_age_months is not null) and coalesce(l.min_age_months, 0) < m[1]::int * case m[2] when 'ปี' then 12 else 1 end`},
		// "Ask first", "no data", "only when the doctor says" and an age of some of the children only are not a limit. LBL-00820 and 00821 speak about aspirin.
		{"OPS-06/S23 not for children, in any words, and the label does not have it", `select c.code || ' ' || s from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id, regexp_split_to_table(l.warnings_th, '\n| · ') s,
			lateral (select substring(s from '(?:ห้ามใช้|ไม่ใช้|ไม่ควรใช้|ไม่แนะนำ|ยังไม่รับรอง|เลี่ยง).*')) k (said), lateral (select substring(said from '(?:เด็ก|ทารก|อายุ)(?:อายุ)?ต่ำกว่า ([0-9]+ (?:ปี|เดือน))(?! ?ที่| ?ใช้เมื่อ| ?หลัง| ?ให้(?!นม))')) a (age)
			where l.audience <> 'adult' and c.code <> 'LBL-00971' /* its 50 mg only */ and split_part(said, 'ต่ำกว่า', 1) !~ 'ไม่มีข้อมูล|ปรึกษา|แพทย์|ใช้ร่วม'
			and (age is not null and coalesce(l.min_age_months, 0) < split_part(age, ' ', 1)::int * case split_part(age, ' ', 2) when 'ปี' then 12 else 1 end
				or l.min_age_months is null and said ~ '^[^ ]*( ?ขณะให้นมบุตร และไม่ใช้)?(ใน|.*ผู้หญิงและ|.*และไม่ใช้ใน|.*และห้ามใช้ใน|.*และไม่แนะนำใน)เด็ก($|[ ,]|และผู้สูงอายุ|และวัยรุ่น$)(?!อายุ| ?[0-9])')`},
		{"OPS-06/S23 the age comes first, and the label does not have it", `select distinct c.code || ' ' || m[1] from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id, lateral regexp_matches(l.warnings_th, 'ต่ำกว่า ([0-9]+) ปี ?(?:ห้ามใช้|ไม่ใช้|ไม่ควรใช้|ไม่แนะนำให้ใช้)', 'g') m
			where coalesce(l.min_age_months, case l.audience when 'adult' then 216 else 0 end) < m[1]::int * 12`},
		{"OPS-06/S23 the dose of an adult from an age that is not of an adult", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id where l.audience = 'adult' and l.min_age_months < 144`},
		{"OPS-06/S23 the age of another drug, or an age that was lost", `select code from (values ('LBL-00820', null), ('LBL-00821', null), ('LBL-00538', 216), ('LBL-00814', 216), ('LBL-00532', 156)) v (code, age) join drugref.content c using (code) join drugref.label l on l.revision_id = c.current_revision_id where l.min_age_months is distinct from v.age`},
		{"OPS-06/S23 over an age that starts at that age", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id,
			lateral regexp_matches(concat_ws(' ', l.how_to_use_th, l.warnings_th), 'ผู้ใหญ่และเด็กอายุเกิน ([0-9]+) ปี|ไม่ใช้ในเด็กอายุ ([0-9]+) ปี(?:ลงมา|หรือน้อยกว่า)') m where l.audience <> 'child' and exists (select from drugref.label_line n where n.revision_id = l.revision_id and field = 'dose')
			and c.code <> 'LBL-00841' and -- it says 6 to 11 years too
			 coalesce(l.min_age_months, 0) < (coalesce(m[1], m[2])::int + 1) * 12`},
		{"OPS-06/S23 up to an age that stops before it", `select c.code from drugref.warning w join drugref.content c on c.current_revision_id = w.revision_id, lateral regexp_matches(w.advice_th, 'ไม่เกิน ([0-9]+) ปี') m where w.max_age_months < (m[1]::int + 1) * 12`},
		// Peanut and soya are in some brands of a capsule, not in the drug.
		{"OPS-06/S24 an allergy that misses a form", `with used as materialized (select distinct x[1] as code, split_part(g.formula, '|', 1) as form from drugref.label_target g, regexp_matches(g.formula, 'ING-[0-9]+', 'g') x)
			select distinct c.code || ' ' || i.code || ' ' || f.area from drugref.warning w join drugref.content c on c.current_revision_id = w.revision_id join drugref.warning_ingredient x on x.revision_id = w.revision_id
			join drugref.ingredient i on i.id = x.ingredient_id join used g on g.code = i.code join drugref.dosage_form f on f.code = g.form where w.topic_kind = 'allergy' and w.topic <> 'allergy_peanut_soy' and f.area <> all (x.areas)`},
		// (66) is about every injection and (76) about every drug for kidney stones, whatever is in them.
		{"OPS-06/S25 general only up to a strength, and the strength is not known", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id where l.legal_class = 'general' and l.legal_basis_th ~ 'ไม่เกิน' and coalesce(l.strength_th, '') !~ '[0-9]'`},
		{"OPS-06/S25 general, and a part of it has no name", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id where l.legal_class = 'general' and exists (select from drugref.label_target g, regexp_matches(g.formula, 'ING-[0-9]+', 'g') x
			join drugref.ingredient i on i.code = x[1] where g.revision_id = l.revision_id and i.name_en ~* '\mothers?\M|combinations')`},
		{"OPS-06/S24 a patch that is a plaster too", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id where (select count(distinct split_part(g.formula, '|', 1)) from drugref.label_target g where g.revision_id = l.revision_id and split_part(g.formula, '|', 1) in ('patch', 'plaster')) = 2`},
		// A drug that is in a label by its other name counts as the same drug.
		{"OPS-06/S26 a label forbids it, and there is no warning for that form and no gap", topicsOfLabels(`select l.revision_id, (regexp_split_to_array(substring(s from '(?:ห้ามใช้|ไม่ใช้)(?!ร่วม|ติดต่อ).*'), 'ไม่แนะนำ|ไม่ควร|ปรึกษา|แจ้งแพทย์|เลี่ยง|ระวัง|ร่วมกับ|ใช้ร่วม|เพื่อ|ยกเว้น|ใช้ยา| ให้นมบุตรหรือเคย|ท้องช่วงอื่น'))[1] as words from drugref.label l, regexp_split_to_table(l.warnings_th, '\n| · ') s where s ~ 'ห้ามใช้|ไม่ใช้'`, labelTopics)},
		// Wider: any word of care, and what one does with the drug. The clause may be about something else too, and then it is only a gap too many.
		{"OPS-06/S26 a label says to take care, and there is no warning for that form and no gap", topicsOfLabels(`select l.revision_id, s as words from drugref.label l, regexp_split_to_table(l.warnings_th, '\n| · ') s where s ~ 'ห้าม|อย่า(?!ง)|ไม่ใช้|ไม่กิน|ไม่ทา|เลี่ยง|ไม่ควร|ไม่แนะนำ|ระวัง|ปรึกษา|แจ้ง|ให้แพทย์'`,
			labelTopics+", ('alcohol', 'สุรา|เหล้า|แอลกอฮอล์'), ('driving', 'ขับรถ|เครื่องจักร'), ('sun', 'แดด'), ('pregnancy', 'ท้องช่วง')")},
		// Whatever the verb is. A clause that says to stop, or to see a doctor, is about what happens after.
		{"OPS-06/S26 a label names a condition, and there is no warning for that form and no gap", topicsOfLabels(`select l.revision_id, s as words from drugref.label l, regexp_split_to_table(l.warnings_th, '\n| · ') s where s !~ 'ให้หยุด|พบแพทย์(?!ก่อน)|ไปโรงพยาบาล'`,
			`('pregnancy', 'ตั้งครรภ์|มีครรภ์|ท้องช่วง|ท้องอ่อน|ท้องแก่'),
				('breastfeeding', 'ให้นม'),
				('driving', 'ขับรถ|ขับขี่|เครื่องจักร'),
				('alcohol', 'สุรา|เหล้า|แอลกอฮอล์|เบียร์'),
				('elderly', 'สูงอายุ|[6-9][0-9] ปี'),
				('liver', 'ตับ(?!อ่อน|ปลา)'),
				('kidney', '(?<!หมวก)ไต(?!ร|ล์|เ)'),
				('heart_failure', 'หัวใจล้มเหลว|หัวใจวาย'),
				('arrhythmia', 'หัวใจเต้น(?:ผิด|ช้า)'),
				('cardiovascular', 'โรคหัวใจ|โรคหลอดเลือด(?:สมอง|หัวใจ)|(?<![ก-๙])หัวใจ(?![ก-๙])'),
				('thrombosis', 'หลอดเลือด(?:ดำ)?อุดตัน|เลือดแข็งตัวง่าย'),
				('bleeding', 'เลือดออกในทางเดินอาหาร|เลือดออกในกระเพาะ|เลือดออกทางช่องคลอดผิดปกติ|เลือดไหลไม่หยุด'),
				('epilepsy', '(?<!ยากัน)(?<!ยาแก้)ชัก(?!นำ)'),
				('respiratory', 'โรคปอด|ทางเดินหายใจอุด'),
				('urinary', 'ต่อมลูกหมาก|ปัสสาวะ(?:ลำบาก|ยาก|ไม่|คั่ง|ขัด)|ทางเดินปัสสาวะอุด|ปัสสาวะติดเชื้อหรืออุดตัน|ปัสสาวะหรือลำไส้อุด'),
				('bowel_obstruction', '(?:ลำไส้|ทางเดินอาหาร|กระเพาะ)[^ ]{0,8}(?:อุดตัน|อุดกั้น|ตีบ)|อุดตัน.{0,20}ในทางเดินอาหาร|ลำไส้กลืนกัน'),
				('asthma', 'หอบหืด'),
				('hypertension', 'ความดัน(?:โลหิต|เลือด)?สูง|คุมความดัน'), ('gout', 'เกาต์|เกาท์|เก๊าท์|เก๊าต์'), ('ulcer', 'แผลในกระเพาะ|แผลกระเพาะ|กระเพาะอาหารอักเสบ|โรคกระเพาะ')`)},
		{"OPS-06/S29 a printed line sends the reader to what is only on the screen", "select c.code || ' ' || x.text_th from drugref.label_line x join drugref.content c on c.current_revision_id = x.revision_id where x.text_th ~ 'ตาราง|วิธีใช้|ดูใน|ดูที่'"},
		// Left for a pharmacist: 208 needs the strength of the bottle, 232 has two ways to choose from, and 362 needs the strength of the tablet. 874 and 875: the time is in the line of the dose, for it differs with the amount.
		{"OPS-06/S29 the full text has an amount by age or weight, or the time between doses, and it is not printed", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id
			where l.dose_source = 'document' and c.code not in ('LBL-00208', 'LBL-00232', 'LBL-00362') and ((l.how_to_use_th ~ 'ครั้งละ [0-9]|[0-9½] *(เม็ด|ml|ช้อน|ซอง|แคปซูล|ชิ้น|หยด|มก)|วันละ [0-9–]+ ml' and not exists (select from drugref.label_line x where x.revision_id = l.revision_id and x.field = 'dose'))
				or (l.how_to_use_th ~ 'ทุก [0-9½–]+ ชั่วโมง|วันละ [0-9]' and c.code not in ('LBL-00874', 'LBL-00875') and not exists (select from drugref.label_line x where x.revision_id = l.revision_id and x.field = 'frequency')))`},
		{"OPS-06/S29 the note says that the document gives no limit for a weight, and one is printed for all", `select c.code from drugref.label_line x join drugref.content c on c.current_revision_id = x.revision_id join drugref.content_revision r on r.id = x.revision_id
			where r.note_th ~ 'ไม่ระบุจำนวนครั้งสูงสุดของช่วง' and x.field = 'frequency' and x.text_th ~ 'ชั่วโมง ไม่เกินวันละ'`},
		// Other spellings, and the names in brackets, count as names. A label that names a group is the next case.
		{"OPS-06/S27 a label forbids it together with a drug, and there is no such pair for that form", `with name as materialized (select m.main_id, n.name from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id, regexp_split_to_table(i.name_th, ' ?\(|\)') n (name) where length(n.name) > 4
				union select m.main_id, v.name from (values ('ING-00633', 'ไรโอซิกัวต์'), ('ING-00633', 'ริโอซิกวต'), ('ING-00380', 'อิทราโคนาโซล'), ('ING-00690', 'สไปโรโนแลกโทน'), ('ING-00377', 'ไอโซเทรทิโนอิน'), ('ING-00377', 'ไอโซเทรติโนอิน')) v (code, name) join drugref.ingredient i using (code) join drugref.ingredient_main m on m.id = i.id)
			, own as materialized (select distinct g.revision_id, m.main_id, d.area from drugref.label_target g join drugref.dosage_form d on d.code = split_part(g.formula, '|', 1), regexp_matches(g.formula, 'ING-[0-9]+', 'g') x join drugref.ingredient i on i.code = x[1] join drugref.ingredient_main m on m.id = i.id)
			, pair as materialized (select a.main_id as a, b.main_id as b, unnest(p.areas_a) as area from drugref.interaction_pair p join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id
				union select b.main_id, a.main_id, unnest(p.areas_b) from drugref.interaction_pair p join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id)
			, said as materialized (select l.revision_id, (regexp_split_to_array(m[1], 'เลี่ยง|ไม่ควร|แจ้ง|ระวัง|ไม่แนะนำ|กินห่าง|เพราะ|ปรึกษา'))[1] as words from drugref.label l, regexp_split_to_table(l.warnings_th, '\n| · ') s,
				regexp_matches(regexp_replace(s, 'อะโปมอร์ฟีน|แมกนีเซียมไตรซิลิเกต|แคลเซียมสูง', '', 'g'), '(?:ห้าม|ไม่)(?:ใช้|กิน|ทา)(?:(?!แจ้ง|ควร|ปรึกษา|ติดต่อ).)*?((?:ร่วมกับ|พร้อม|ใช้กับซิซาไพรด์|(?:หรือ|และ|กำลัง)ใช้).*)') m)
			, named as materialized (select distinct s.revision_id, n.main_id, n.name from said s join name n on strpos(s.words, n.name) > 0)
			select distinct c.code || ' ' || n.name || ' ' || f.area from named n join drugref.content c on c.current_revision_id = n.revision_id join own f using (revision_id)
			where c.code <> 'LBL-00972' -- the note says that a drafter wrote that sentence without a document
			and not exists (select from own o where (o.revision_id, o.main_id) = (n.revision_id, n.main_id)) and not exists (select from own o join pair p on p.a = o.main_id and p.area = o.area where o.revision_id = n.revision_id and o.area = f.area and p.b = n.main_id)`},
		{"OPS-06/S27 a label forbids a group of drugs, and it is not noted that not all of them are pairs", `select distinct c.code || ' ' || s from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id, regexp_split_to_table(l.warnings_th, '\n| · ') s
			where s ~ '(?:ห้าม|ไม่)(?:ใช้|กิน|ทา)(?:ร่วมกับ|พร้อม)ยา[^ ]*(?:เบาหวาน|คุมกำเนิด|สเตียรอยด์|เชื้อรา|เอ็นเสด|เบตาบล็อก|เอโซล|ไวรัส|อื่น|บางชนิด|ทุกชนิด)|(?:ห้าม|ไม่)ใช้(?:(?!แจ้ง|ควร|ปรึกษา).)*(?:(?:หรือ|กำลัง)ใช้ยา(?:สเตียรอยด์|นอนหลับ)|หรือใช้ อีเพลอรีโนน|และใช้ยาต้านไวรัสบางชนิด|ใช้กับซิซาไพรด์)'
			and c.code <> 'LBL-00972'
			and exists (select from drugref.label_target g where g.revision_id = l.revision_id) and not exists (select from drugref.interaction_gap g where strpos(s, g.said_th) > 0)`},
		{"OPS-06/S27 a label forbids the MAO inhibitors, and one of them is no pair and not noted", `select distinct c.code || ' ' || m.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id, regexp_split_to_table(l.warnings_th, '\n| · ') s
			, (values ('Linezolid'), ('Moclobemide'), ('Phenelzine'), ('Selegiline')) v (name) join drugref.ingredient m on m.name_en = v.name
			where s ~ '(?:ห้าม|ไม่)ใช้(?:(?!แจ้ง|ควร|ปรึกษา).)*(?:ร่วมกับ|(?:หรือ|กำลัง)ใช้)(?:(?!แจ้ง|ควร|ปรึกษา).)*MAOI' and not exists (select from drugref.interaction_gap g where strpos(s, g.said_th) > 0)
			and exists (select from drugref.label_target g where g.revision_id = l.revision_id) and not exists (select from drugref.label_target g, regexp_matches(g.formula, 'ING-[0-9]+', 'g') x join drugref.ingredient i on i.code = x[1]
				where g.revision_id = l.revision_id and (i.id = m.id or exists (select from drugref.interaction_pair p where (p.ingredient_a_id, p.ingredient_b_id) in ((i.id, m.id), (m.id, i.id)))))`},
		{"OPS-06/S28 an interaction names two drugs, or a group they are of, and they are no pair and not noted", `with grp as materialized (select v.name, m.main_id from (values
				('ยาแก้ปวดกลุ่มเอ็นเสด', 'Diclofenac,Etodolac,Ibuprofen,Ketorolac,Lornoxicam,Nabumetone,Naproxen,Parecoxib,Tiaprofenic acid'),
				('ยาแก้ปวดกลุ่มโอปิออยด์', 'Buprenorphine,Codeine,Fentanyl,Methadone,Morphine,Oxycodone,Pentazocine,Pethidine,Tramadol'),
				('ยาคลายกังวลกลุ่มเบนโซไดอะซีพีน', 'Alprazolam,Chlordiazepoxide,Clonazepam,Clorazepate,Diazepam,Lorazepam,Midazolam'),
				('ยาต้านการแข็งตัวของเลือดกลุ่ม DOAC', 'Apixaban,Dabigatran,Edoxaban,Rivaroxaban'), ('ยาต้านเกล็ดเลือด', 'Aspirin,Cilostazol,Clopidogrel,Prasugrel,Ticagrelor'),
				('ยาความดันกลุ่ม ACE inhibitor', 'Captopril,Enalapril,Lisinopril,Perindopril,Quinapril,Ramipril'), ('ยาความดันกลุ่ม ARB', 'Candesartan,Eprosartan,Losartan,Valsartan'),
				('ยาต้านเศร้ากลุ่ม SSRI', 'Escitalopram,Fluoxetine,Fluvoxamine,Paroxetine,Sertraline'), ('ยาต้านเศร้ากลุ่ม TCA', 'Amitriptyline,Clomipramine,Doxepin,Imipramine,Nortriptyline'),
				('ยากลุ่ม MAOI', 'Linezolid,Moclobemide,Phenelzine,Selegiline'), ('ยาแก้คัดจมูกชนิดกิน', 'Ephedrine,Phenylephrine,Phenylpropanolamine,Pseudoephedrine'),
				('ยากลุ่มเออร์กอต', 'Bromocriptine,Cabergoline,Ergometrine,Ergotamine,Methylergometrine,Nicergoline'), ('ยาไมเกรนกลุ่มทริปแทน', 'Eletriptan,Sumatriptan'), ('ยาเบาหวานกลุ่มซัลโฟนิลยูเรีย', 'Chlorpropamide,Glibenclamide,Gliclazide,Glimepiride,Glipizide'),
				('ยาฆ่าเชื้อกลุ่มควิโนโลน', 'Ciprofloxacin,Levofloxacin,Moxifloxacin,Norfloxacin,Ofloxacin,Prulifloxacin'), ('ยาฆ่าเชื้อกลุ่มเตตราไซคลีน', 'Doxycycline,Lymecycline,Minocycline,Tetracycline'),
				('ยาลดกรดและแร่ธาตุ (แคลเซียม แมกนีเซียม อะลูมิเนียม เหล็ก สังกะสี)', 'Aluminium hydroxide,Calcium,Calcium carbonate,Iron (ferrous),Magnesium,Magnesium hydroxide,Zinc')
				) v (name, drugs), regexp_split_to_table(v.drugs, ',') d join drugref.ingredient i on i.name_en = d join drugref.ingredient_main m on m.id = i.id
				union select n, m.main_id from drugref.ingredient i join drugref.ingredient_main m on m.id = i.id, regexp_split_to_table(i.name_th, ' ?\(|\)') n where n <> '')
			, side as materialized (select t.revision_id, t.drugs_a_th || ' กับ ' || t.drugs_b_th || ': ' as said, w.side, g.main_id from drugref.interaction t, lateral (values ('a', t.drugs_a_th), ('b', t.drugs_b_th)) w (side, words), regexp_split_to_table(w.words, ', ') x join grp g on g.name = x)
			, pair as materialized (select a.main_id as a, b.main_id as b from drugref.interaction_pair p join drugref.ingredient_main a on a.id = p.ingredient_a_id join drugref.ingredient_main b on b.id = p.ingredient_b_id)
			select distinct c.code || ' ' || a.main_id || ' ' || b.main_id from side a join side b on b.revision_id = a.revision_id and a.side = 'a' and b.side = 'b' and a.main_id <> b.main_id join drugref.content c on c.current_revision_id = a.revision_id
			where not exists (select from pair p where (p.a, p.b) = (a.main_id, b.main_id)) and not exists (select from pair p where (p.a, p.b) = (b.main_id, a.main_id))
			and not exists (select from drugref.interaction_gap g join drugref.ingredient_main m on m.id = g.ingredient_id where m.main_id in (a.main_id, b.main_id) and starts_with(g.said_th, a.said))`},
		{"OPS-06/S25 a class that no rule of its drugs gives", `with used as materialized (select distinct g.revision_id, x[1] as code from drugref.label_target g, regexp_matches(g.formula, 'ING-[0-9]+', 'g') x)
			, given as materialized (select distinct u.revision_id, t.legal_class from used u join drugref.ingredient i on i.code = u.code join drugref.legal_rule r on r.ingredient_id = i.id join drugref.legal_item t on t.code = r.legal_item)
			select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id where l.legal_class not in ('unknown', 'general', 'household') and l.legal_basis_th !~ '\((66|76)\)'
			and not exists (select from given g where (g.revision_id, g.legal_class) = (l.revision_id, l.legal_class))
			and exists (select from drugref.label_target g where g.revision_id = l.revision_id)`},
		{"OPS-06/S25 tramadol alone, swallowed, that is not specially controlled", `select c.code from drugref.label l join drugref.content c on c.current_revision_id = l.revision_id join drugref.label_target g on g.revision_id = l.revision_id
			where split_part(g.formula, '|', 2) = 'oral' and split_part(g.formula, '|', 3) ~ '^ING-00752(:[^+]*)?$' and l.legal_class <> 'special'`},
		{"OPS-06/S25 an exception that makes it stricter, and a rule that is sure", `select i.code from drugref.legal_rule r join drugref.ingredient i on i.id = r.ingredient_id where r.certain and exists (select from drugref.legal_rule o join drugref.legal_item t on t.code = o.legal_item join drugref.legal_item m on m.code = r.legal_item
			join drugref.legal_class a on a.code = t.legal_class join drugref.legal_class b on b.code = m.legal_class join drugref.legal_exception e on e.items @> array[o.legal_item, r.legal_item] where o.ingredient_id = r.ingredient_id and not o.certain and a.rank > b.rank)`},
		{"OPS-06/S22 one drug under two names", `select string_agg(code, ' ') from (select m.code, lower(regexp_replace(i.name_en, '[^a-zA-Z]', '', 'g')) as name from drugref.ingredient i join drugref.ingredient_main x on x.id = i.id join drugref.ingredient m on m.id = x.main_id) n group by name having count(distinct code) > 1
			union all select a || ' ' || b from (values ('ING-00176', 'ING-00177'), ('ING-00225', 'ING-00226'), ('ING-00658', 'ING-00659'), ('ING-00019', 'ING-00678'), ('ING-00565', 'ING-00559'), ('ING-00524', 'ING-00525'), ('ING-00529', 'ING-00525'), ('ING-00778', 'ING-00777'), ('ING-00779', 'ING-00777'), ('ING-00488', 'ING-00487')) v (a, b) where (select main_id from drugref.ingredient_main m join drugref.ingredient i using (id) where i.code = a) <> (select main_id from drugref.ingredient_main m join drugref.ingredient i using (id) where i.code = b)`},
		{"OPS-06/S19 a warning or a pair without a document", `select revision_id::text from drugref.warning_ingredient w where not exists (select from drugref.revision_document o where (o.revision_id, o.ingredient_a_id) = (w.revision_id, w.ingredient_id))
			union all select revision_id::text from drugref.interaction_pair p where not exists (select from drugref.revision_document o where (o.revision_id, o.ingredient_a_id, o.ingredient_b_id) = (p.revision_id, p.ingredient_a_id, p.ingredient_b_id))`},
		{"OPS-06/S19 a language that is missing", "select p.text_th || ' ' || l.code from drugref.phrase p cross join drugref.language l where not exists (select from drugref.phrase_translation t where (t.revision_id, t.lang) = (p.revision_id, l.code))"},
	} {
		if found := all[string](t, d.Owner, c.wrong); len(found) != 0 {
			t.Errorf("%s: %d, such as %q", c.name, len(found), found[0])
		}
	}

	if got := all[int64](t, d.Owner, "select count(*) from drugref.label where has_unsourced")[0]; got != 373 {
		t.Errorf("OPS-06/S22 %d labels have words without a document, the list has 373", got)
	}

	// What it must not hold, looked for in every value of every table.
	for _, table := range []string{"drug_registration", "item_revision", "item_change"} {
		if got := all[int64](t, d.Owner, "select count(*) from drugref."+table+" x join drugref.release r on r.id = x.release_id where r.version = 1")[0]; got != 0 {
			t.Errorf("OPS-06/S20 %s holds %d items", table, got)
		}
	}
	for _, table := range all[string](t, d.Owner, centralTables) {
		if slices.Contains(itemTables, strings.TrimPrefix(table, "drugref.")) {
			continue // S34 reads these: a shop can be the maker of a drug
		}
		if found := all[string](t, d.Owner, `select x::text from `+table+` x where x::text ~* '(^|[^a-z])tmt([^a-z]|$)|(^|[^0-9])885[0-9]{10}([^0-9]|$)|รายการเดิม|รายการร้าน|รายการของร้าน|ร้าน(?!ยา|ควร)|รายการขาย|per/freq|คีย์|_note|ชีต' limit 1`); len(found) != 0 {
			t.Errorf("OPS-06/S20 %s holds %s", table, found[0])
		}
	}
	// "ข้อมูลความปลอดภัยไม่พอ" says that not enough is known, which is right to say.
	if found := all[string](t, d.Owner, `select x from (select message_th || ' ' || advice_th from drugref.warning union all select effect_th || ' ' || management_th from drugref.interaction
		union all select concat_ws(' ', effect_th, management_th) from drugref.interaction_pair
		union all select concat_ws(' ', used_for_th, how_to_use_th, warnings_th, notice_th) from drugref.label union all select text_th from drugref.label_line where text_th is not null union all select text_th from drugref.phrase) v (x) where replace(replace(x, 'ความปลอดภัย', ''), 'ไม่ปลอดภัย', '') ~ 'ปลอดภัย'`); len(found) != 0 {
		t.Errorf("OPS-06/S20 says that something is safe: %q", found)
	}
}

// labelTopics are the topics that a label may name, and how it writes them.
const labelTopics = `('pregnancy', 'ตั้งครรภ์'), ('breastfeeding', 'ให้นม(?!บุตร(?:ให้|หรือเคยเป็น))'), ('allergy_nsaid', 'แอสไพริน|เอ็นเสด|NSAID'), ('allergy_penicillin', 'แพ้.{0,30}เพนิซิลลิน'), ('allergy_sulfonamide', 'แพ้.{0,30}(?:ซัลฟา|ซัลโฟนาไมด์)'), ('allergy_cephalosporin', 'แพ้.{0,30}เซฟาโลสปอริน'),
	('thrombosis', 'ลิ่มเลือด'), ('porphyria', 'พอร์ไฟเรีย'), ('myasthenia', 'กล้ามเนื้ออ่อนแรง'), ('g6pd', 'G6PD'), ('glaucoma', 'ต้อหิน'), ('kidney', '(?:โรค|หรือ)ไต|ไตเสื่อม|ไตวาย|ล้างไต|ฟอกไต|ไตทำงาน'),
	('liver', 'โรคตับ|ตับแข็ง|ตับวาย|ตับอักเสบ'), ('asthma', '(?<!รักษา)หอบหืด'), ('ulcer', 'แผลในกระเพาะ|แผลกระเพาะ|ในทางเดินอาหาร'), ('heart_failure', 'หัวใจล้มเหลว'), ('cardiovascular', 'กล้ามเนื้อหัวใจตาย|หัวใจขาดเลือด|อัมพาต|เจ็บหน้าอก'), ('arrhythmia', 'หัวใจเต้นผิดจังหวะ|หัวใจเต้นช้า'),
	('urinary', 'ต่อมลูกหมากโต|ปัสสาวะไม่ออก|ปัสสาวะขัด|ปัสสาวะคั่ง'), ('epilepsy', 'ลมชัก|โรคชัก'), ('bowel_obstruction', 'ลำไส้อุดตัน|ลำไส้อุดกั้น'), ('hyperkalemia', 'โพแทสเซียม(?:ในเลือด)?สูง'), ('bleeding', 'ไข้เลือดออก|เลือดออกง่าย|(?<!หรือ)มีเลือดออก|เสี่ยงเลือดออก|เลือดออกภายใน'), ('respiratory', 'หยุดหายใจ|กดการหายใจ|ปอดอุดกั้น|หายใจล้มเหลว'),
	('gout', 'เกาต์'), ('thyroid', '(?<!พารา)ไทรอยด์'), ('depression', 'ซึมเศร้า'), ('parkinson', 'พาร์กินสัน'), ('hypertension', 'ความดัน(?:โลหิต|เลือด)?สูง'), ('diabetes', 'เบาหวาน'),
	('elderly', 'ผู้สูงอายุ'), ('allergy_aminoglycoside', 'แพ้.{0,60}(?:อะมิโนไกลโคไซด์|นีโอมัยซิน)'), ('allergy_macrolide', 'แพ้.{0,40}แม[คก]?โครไลด์'), ('allergy_quinolone', 'แพ้.{0,40}ควิโนโลน'), ('allergy_tetracycline', 'แพ้.{0,60}เตตราไซคลี?ิ?น'), ('allergy_opioid', 'แพ้.{0,60}โอปิออยด์'),
	('allergy_iodine', 'แพ้.{0,20}ไอโอดีน'), ('allergy_anticonvulsant', 'แพ้.{0,30}ยากันชัก'), ('allergy_peanut_soy', 'แพ้.{0,60}ถั่ว|ถั่ว.{0,40}แพ้')`

// topicsOfLabels finds the labels that say a topic, where neither a warning for a form of the label nor a gap knows of it.
// said gives revision_id and words, and topics the words to look for in them.
func topicsOfLabels(said, topics string) string {
	return `with f as materialized (select distinct l.revision_id, m.main_id, d.area from drugref.label l join drugref.label_target g using (revision_id) join drugref.dosage_form d on d.code = split_part(g.formula, '|', 1), regexp_matches(g.formula, 'ING-[0-9]+', 'g') x join drugref.ingredient i on i.code = x[1] join drugref.ingredient_main m on m.id = i.id)
			, said as materialized (` + said + `)
			, forbidden as materialized (select distinct said.revision_id, t.topic from said join (values ` + topics + `) t (topic, words) on said.words ~ t.words)
			, warned as materialized (select distinct m.main_id, w.topic, unnest(x.areas) as area from drugref.warning_ingredient x join drugref.warning w using (revision_id) join drugref.ingredient_main m on m.id = x.ingredient_id)
			, gap as materialized (select distinct m.main_id, g.topic from drugref.warning_gap g join drugref.ingredient_main m on m.id = g.ingredient_id)
			select distinct c.code || ' ' || b.topic || ' ' || f.area from forbidden b join f using (revision_id) join drugref.content c on c.current_revision_id = b.revision_id
			where not exists (select from f o join warned w using (main_id) where o.revision_id = b.revision_id and w.topic = b.topic and w.area = f.area)
			and not exists (select from f o join gap g using (main_id) where o.revision_id = b.revision_id and g.topic = b.topic)`
}

func TestCentralDataRefusesMistakes(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec := func(sql string) error { _, err := d.Owner.Exec(t.Context(), sql); return err }
	const revision = "(select revision_id from drugref.%s order by revision_id limit 1)"
	label, phrase := fmt.Sprintf(revision, "label"), "(select revision_id from drugref.phrase where text_th = 'วันละ {n} ครั้ง')"
	for _, c := range []struct{ name, sql, says string }{
		{"unknown ingredient", "insert into drugref.label_target values (" + label + ", 'tablet|oral|ING-00001:10mg+ING-99999:5mg')", "not a formula"},
		{"unknown form", "insert into drugref.label_target values (" + label + ", 'tablets|oral|ING-00001:10mg')", "not a formula"},
		{"ingredients in another order", "insert into drugref.label_target values (" + label + ", 'tablet|oral|ING-00002:5mg+ING-00001:10mg')", "not a formula"},
		{"number left out", "insert into drugref.label_line values (" + label + ", 99, 'dose', " + phrase + ", '{}')", "do not fit"},
		{"number that is empty", "insert into drugref.label_line values (" + label + `, 99, 'dose', ` + phrase + `, '{"n": ""}')`, "check constraint"},
		{"number that is a list", "insert into drugref.label_line values (" + label + `, 99, 'dose', ` + phrase + `, '{"n": []}')`, "check constraint"},
		{"another number in a translation", "update drugref.phrase_translation set translated = '{n} times in 2 days' where lang = 'en' and revision_id = " + phrase, "same numbers"},
		{"1 in Japanese that is not each time", "update drugref.phrase_translation set translated = '{n}回 1' where lang = 'ja' and revision_id = " + phrase, "same numbers"},
		{"merged into itself", "update drugref.ingredient set merged_into_id = id, merged_release_id = 1 where code = 'ING-00001'", "check constraint"},
	} {
		if err := exec(c.sql); err == nil || !strings.Contains(err.Error(), c.says) {
			t.Errorf("OPS-06/S21 %s: got %v, want %q", c.name, err, c.says)
		}
	}
	for _, formula := range []string{`"mg", 5, "mL"`, `"mg", 0.005, "L"`} {
		if got := all[string](t, d.Owner, `select drugref.formula('oral_liquid', 'oral', true, false, '[["ING-00001", 5, `+formula+`]]')`); !slices.Equal(got, []string{"oral_liquid|oral|ING-00001:1mg/mL"}) {
			t.Errorf("OPS-06/S21 5 mg in 5 mL is %q", got)
		}
	}
	merge := func(from, into string) error {
		return exec(fmt.Sprintf("update drugref.ingredient set merged_into_id = (select id from drugref.ingredient where code = '%s'), merged_release_id = (select max(id) from drugref.release) where code = '%s'", into, from))
	}
	if err := merge("ING-00003", "ING-00002"); err != nil {
		t.Fatal(err)
	}
	if err := merge("ING-00004", "ING-00003"); err == nil || !strings.Contains(err.Error(), "main ingredient") {
		t.Errorf("OPS-06/S21 merged into one that was merged: %v", err)
	}
	if err := merge("ING-00002", "ING-00001"); err != nil {
		t.Fatal(err)
	}
	if got := all[string](t, d.Owner, "select drugref.main_formula('tablet|oral|ING-00003:10mg+ING-00005:5mg')"); !slices.Equal(got, []string{"tablet|oral|ING-00001:10mg+ING-00005:5mg"}) {
		t.Errorf("OPS-06/S21 the formula of a merged ingredient is %q", got)
	}
}
