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
			fmt.Fprintln(os.Stderr, failure(err))
		}
		os.Exit(1)
	}
}

// errPrint comes after both files were written: they are whole and may be given out.
var errPrint = errors.New("ครบแล้ว แต่พิมพ์สรุปไม่ได้")

// failure is what the person who runs this reads. Whether there are files or not comes first.
func failure(err error) string {
	if errors.Is(err, errPrint) {
		return err.Error()
	}
	return "ไม่ได้สร้างแพ็กเกจ: " + err.Error()
}

func run(args []string, out io.Writer) error {
	f := flag.NewFlagSet("drugpack", flag.ContinueOnError)
	source := f.String("source", "drug-content", "โฟลเดอร์ต้นฉบับ")
	previous := f.String("previous", "", "zip ของรุ่นที่แจกอยู่ตอนนี้ เว้นได้เฉพาะรุ่น 1")
	published := f.String("published", "", "latest.json ที่แจกอยู่ตอนนี้ ต้องเข้าคู่กับ -previous และโหลดจากที่แจกจริงทั้งสองไฟล์")
	to := f.String("out", "", "โฟลเดอร์ว่างที่มีอยู่แล้ว สำหรับวาง zip กับ latest.json")
	if err := f.Parse(args); err != nil {
		return err
	}
	if *to == "" || f.NArg() > 0 {
		f.Usage()
		return errors.New("ต้องบอก -out และไม่มีคำอื่นต่อท้าย")
	}
	before, err := readIfGiven(*previous)
	if err != nil {
		return err
	}
	says, err := readIfGiven(*published)
	if err != nil {
		return err
	}
	file, latest, err := drugref.BuildPack(os.DirFS(*source), before, says)
	if err != nil {
		return err
	}
	r, err := drugref.ParseLatest(latest)
	if err != nil {
		return err
	}
	// The zip first: latest.json tells shops that it is there.
	if err := save(*to, output{r.File, file}, output{"latest.json", latest}); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(out, "%s รุ่น %d รูปแบบ %d\nSHA-256 %s\n", r.File, r.Version, r.Format, r.SHA256); err != nil {
		return fmt.Errorf("เขียน %s กับ latest.json %w: %w", r.File, errPrint, err)
	}
	return nil
}

func readIfGiven(path string) ([]byte, error) {
	if path == "" {
		return nil, nil
	}
	return fs.ReadFile(os.DirFS(filepath.Dir(path)), filepath.Base(path))
}

type output struct {
	name string
	data []byte
}

// save writes all files in this order, or leaves none behind. It refuses a folder with something in
// it: files of two versions must not be given out together. Who may read the files follows from the
// umask of whoever runs this, as with every file that is meant to be given out.
func save(to string, files ...output) error {
	root, err := os.OpenRoot(to)
	if err != nil {
		return err
	}
	defer root.Close()
	if there, err := fs.ReadDir(root.FS(), "."); err != nil {
		return err
	} else if len(there) > 0 {
		return fmt.Errorf("%s ต้องเป็นโฟลเดอร์ว่าง", to)
	}
	for i, f := range files {
		if err := write(root, f); err != nil {
			for _, f := range files[:i+1] {
				if e := root.Remove(f.name); e != nil && !errors.Is(e, fs.ErrNotExist) {
					err = errors.Join(err, e)
				}
			}
			return err
		}
	}
	return nil
}

func write(root *os.Root, f output) error {
	file, err := root.Create(f.name)
	if err != nil {
		return err
	}
	_, err = file.Write(f.data)
	return errors.Join(err, file.Close())
}
