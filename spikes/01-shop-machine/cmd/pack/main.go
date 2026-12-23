// pack builds cmd/setup/payload.zip: our program, the parts of PostgreSQL we use, and the Visual C++ runtime.
// It fails when a file needs a DLL that a clean Windows does not have.
package main

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"debug/pe"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"golang.org/x/sync/errgroup"
)

func main() {
	pgsql := flag.String("pg", `C:\Program Files\PostgreSQL\17`, "PostgreSQL folder")
	exe := flag.String("exe", "build/pharmaflow.exe", "our program")
	out := flag.String("out", "cmd/setup/payload.zip", "")
	flag.Parse()
	sys := filepath.Join(os.Getenv("SystemRoot"), "System32")
	files := map[string]string{"pharmaflow.exe": *exe} // name in zip -> source

	bin := filepath.Join(*pgsql, "bin")
	missing := map[string][]string{}
	osDLL := map[string]bool{}
	var add func(zipDir, path string)
	add = func(zipDir, path string) {
		name := zipDir + "/" + filepath.Base(path)
		if _, ok := files[name]; ok {
			return
		}
		files[name] = path
		libs, err := imports(path)
		check(err)
		if len(libs) == 0 && !strings.Contains(name, "icudt") { // icudt is data only
			check(fmt.Errorf("%s: no imports found", path))
		}
		for _, l := range libs {
			low := strings.ToLower(l)
			if low == "postgres.exe" {
				continue
			}
			if p := filepath.Join(bin, l); exists(p) {
				add("pgsql/bin", p)
			} else if strings.HasPrefix(low, "vcruntime") || strings.HasPrefix(low, "msvcp") {
				if p := filepath.Join(sys, l); exists(p) { // not part of Windows; Microsoft allows shipping it beside the program
					add("pgsql/bin", p)
				} else {
					missing[l] = append(missing[l], name)
				}
			} else if strings.HasPrefix(low, "api-ms-win-") || exists(filepath.Join(sys, l)) {
				osDLL[low] = true
			} else {
				missing[l] = append(missing[l], name)
			}
		}
	}
	for _, n := range []string{"postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore"} {
		add("pgsql/bin", filepath.Join(bin, n+".exe"))
	}
	lib, err := filepath.Glob(filepath.Join(*pgsql, "lib", "*.dll"))
	check(err)
	for _, l := range lib {
		b := strings.ToLower(filepath.Base(l))
		// initdb needs the encoding converters, snowball and plpgsql; the rest are optional extensions.
		if strings.Contains(b, "_and_") || b == "dict_snowball.dll" || b == "plpgsql.dll" || b == "euc2004_sjis2004.dll" || b == "libpqwalreceiver.dll" {
			add("pgsql/lib", l)
		}
	}
	share := filepath.Join(*pgsql, "share")
	check(filepath.WalkDir(share, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(share, p)
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, "extension/") && !strings.HasPrefix(rel, "extension/plpgsql") || strings.HasPrefix(rel, "locale/") || strings.HasPrefix(rel, "doc/") || strings.HasPrefix(rel, "contrib/") {
			return nil
		}
		files["pgsql/share/"+rel] = p
		return nil
	}))
	if l := filepath.Join(*pgsql, "server_license.txt"); exists(l) {
		files["pgsql/LICENSE.txt"] = l
	}
	if len(missing) > 0 {
		fmt.Println("DLLs a clean Windows would not have:", missing)
		os.Exit(1)
	}

	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	f, err := os.Create(*out)
	check(err)
	w := zip.NewWriter(f)
	// Files are compressed side by side, then written in order.
	var raw, pgRaw int64
	small := make([]bytes.Buffer, len(names))
	heads := make([]*zip.FileHeader, len(names))
	var g errgroup.Group
	g.SetLimit(runtime.NumCPU())
	for i, n := range names {
		g.Go(func() error {
			b, err := os.ReadFile(files[n])
			if err != nil {
				return err
			}
			heads[i] = &zip.FileHeader{Name: n, Method: zip.Deflate, CRC32: crc32.ChecksumIEEE(b), UncompressedSize64: uint64(len(b))}
			z, err := flate.NewWriter(&small[i], flate.BestCompression)
			if err != nil {
				return err
			}
			_, err = z.Write(b)
			return errors.Join(err, z.Close())
		})
	}
	check(g.Wait())
	for i, n := range names {
		raw += int64(heads[i].UncompressedSize64)
		if strings.HasPrefix(n, "pgsql/") {
			pgRaw += int64(heads[i].UncompressedSize64)
		}
		heads[i].CompressedSize64 = uint64(small[i].Len())
		z, err := w.CreateRaw(heads[i])
		check(err)
		_, err = small[i].WriteTo(z)
		check(err)
	}
	check(w.Close())
	st, _ := f.Stat()
	check(f.Close())
	var vc, sysList []string
	for n := range files {
		if l := strings.ToLower(n); strings.Contains(l, "vcruntime") || strings.Contains(l, "msvcp") {
			vc = append(vc, filepath.Base(n))
		}
	}
	for d := range osDLL {
		if !strings.HasPrefix(d, "api-ms-win-") {
			sysList = append(sysList, d)
		}
	}
	sort.Strings(vc)
	sort.Strings(sysList)
	fmt.Printf("%d files, %.1f MB on disk (PostgreSQL %.1f MB), zip %.1f MB\nVC++ runtime added: %v\nfrom Windows: %v\n", len(names), mb(raw), mb(pgRaw), mb(st.Size()), vc, sysList)
}

func mb(n int64) float64 { return float64(n) / (1 << 20) }
func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}
func check(err error) {
	if err != nil {
		fmt.Println("pack:", err)
		os.Exit(1)
	}
}

// imports reads the DLL names from the import and delay-import tables. Go's debug/pe cannot do this:
// ImportedLibraries is a stub and ImportedSymbols skips DLLs that are only imported by ordinal, such as libpq.dll.
func imports(path string) ([]string, error) {
	f, err := pe.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h, ok := f.OptionalHeader.(*pe.OptionalHeader64)
	if !ok {
		return nil, fmt.Errorf("%s is not a 64-bit program", path)
	}
	at := func(rva uint32) []byte {
		for _, s := range f.Sections {
			if rva >= s.VirtualAddress && rva < s.VirtualAddress+s.Size {
				d, err := s.Data()
				if err != nil {
					return nil
				}
				return d[rva-s.VirtualAddress:]
			}
		}
		return nil
	}
	var out []string
	for _, t := range []struct{ dir, size, name int }{{pe.IMAGE_DIRECTORY_ENTRY_IMPORT, 20, 12}, {pe.IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT, 32, 4}} {
		rva := h.DataDirectory[t.dir].VirtualAddress
		if rva == 0 {
			continue
		}
		for b := at(rva); len(b) >= t.size; b = b[t.size:] {
			n := binary.LittleEndian.Uint32(b[t.name:])
			if n == 0 {
				break
			}
			s := at(n)
			end := bytes.IndexByte(s, 0)
			if end <= 0 {
				return nil, fmt.Errorf("%s: bad import table", path)
			}
			out = append(out, string(s[:end]))
		}
	}
	return out, nil
}
