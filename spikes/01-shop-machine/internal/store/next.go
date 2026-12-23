//go:build next

package store

// The "next version" of the program, only for test/update.mjs.
func init() {
	extra["00003_note.sql"] = "-- +goose Up\nalter table sale add column note text not null default '';\n"
	for i, t := range tables {
		if t.name == "sale" {
			tables[i].cols += ",note"
			tables[i].kinds += "s"
		}
	}
}
