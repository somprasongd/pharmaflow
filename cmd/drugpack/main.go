// Command drugpack makes the pack of drug content that shops download, from drug-content/.
// The project runs it for each release of the content. Shops never do.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stderr, "ไม่ได้สร้างแพ็กเกจ:", err)
		}
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	f := flag.NewFlagSet("drugpack", flag.ContinueOnError)
	source := f.String("source", "drug-content", "โฟลเดอร์ต้นฉบับ")
	previous := f.String("previous", "", "zip ของรุ่นที่แจกอยู่ตอนนี้ เว้นได้เฉพาะรุ่น 1")
	to := f.String("out", "", "โฟลเดอร์ว่างที่จะวาง zip กับ latest.json")
	if err := f.Parse(args); err != nil {
		return err
	}
	if *to == "" || f.NArg() > 0 {
		f.Usage()
		return errors.New("ต้องบอก -out และไม่มีคำอื่นต่อท้าย")
	}
	var before []byte
	if *previous != "" {
		var err error
		if before, err = fs.ReadFile(os.DirFS(filepath.Dir(*previous)), filepath.Base(*previous)); err != nil {
			return err
		}
	}
	file, latest, err := drugref.BuildPack(os.DirFS(*source), before)
	if err != nil {
		return err
	}
	r, err := drugref.ParseLatest(latest)
	if err != nil {
		return err
	}
	if err := save(*to, map[string][]byte{r.File: file, "latest.json": latest}); err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "%s รุ่น %d รูปแบบ %d\nSHA-256 %s\n", r.File, r.Version, r.Format, r.SHA256)
	return err
}

// save refuses a folder with something in it: files of two versions must not be given out together.
func save(to string, files map[string][]byte) error {
	if err := os.MkdirAll(to, 0o750); err != nil {
		return err
	}
	if there, err := os.ReadDir(to); err != nil {
		return err
	} else if len(there) > 0 {
		return fmt.Errorf("%s ต้องเป็นโฟลเดอร์ว่าง", to)
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(to, name), data, 0o600); err != nil {
			return err
		}
	}
	return nil
}
