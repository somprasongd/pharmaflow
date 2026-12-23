package app

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/rand"
	"sync"

	"github.com/gofiber/fiber/v3"
)

// drugList is a made-up list, as long as the national drug list and with names of similar length. None of it is a real drug.
var drugList = sync.OnceValues(func() (ver string, gz []byte) {
	r := rand.New(rand.NewSource(1))
	en := []string{"zor", "bel", "mi", "tra", "quo", "lex", "pan", "du", "ver", "nix", "sol", "fa", "gri", "tem", "oxi", "ra"}
	th := []string{"ซอร์", "เบล", "มิ", "ทรา", "โค", "เล็กซ์", "แพน", "ดู", "เวอร์", "นิกซ์", "โซล", "ฟา", "กริ", "เทม", "ออกซี", "รา"}
	unit := []string{"เม็ด", "แคปซูล", "ขวด", "หลอด", "ซอง"}
	form := []string{"tablet", "film-coated tablet", "capsule, hard", "oral suspension", "cream", "solution for injection"}
	rows := make([][5]string, 17000)
	for i := range rows {
		var e, t string
		for range 3 + r.Intn(2) {
			k := r.Intn(len(en))
			e += en[k]
			t += th[k]
		}
		var g string
		for range 4 {
			g += en[r.Intn(len(en))]
		}
		rows[i] = [5]string{fmt.Sprintf("X%06d", i+1), fmt.Sprintf("%s %s (สมมติ) บริษัท ทดสอบ %d จำกัด", e, t, r.Intn(300)), g + " " + form[r.Intn(len(form))],
			fmt.Sprintf("%d mg", 5*(1+r.Intn(200))), unit[r.Intn(len(unit))]}
	}
	b, _ := json.Marshal(rows)
	h := sha256.Sum256(b)
	ver = hex.EncodeToString(h[:6])
	var buf bytes.Buffer
	w, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	fmt.Fprintf(w, `{"ver":%q,"rows":%s}`, ver, b)
	w.Close()
	return ver, buf.Bytes()
})

// drugs is sent again only when it has changed.
func (a *App) drugs(c fiber.Ctx) error {
	ver, gz := drugList()
	if c.Query("have") == ver {
		return c.SendStatus(204)
	}
	c.Set("Content-Type", "application/json")
	c.Set("Content-Encoding", "gzip")
	return c.Send(gz)
}
