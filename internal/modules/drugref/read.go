package drugref

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
)

var (
	// ErrOlder means the shop already has a later version.
	ErrOlder = errors.New("แพ็กเกจเก่ากว่ารุ่นที่ใช้อยู่")
	// ErrNewerFormat means only a newer program can read the pack.
	ErrNewerFormat = errors.New("แพ็กเกจใช้รูปแบบที่ใหม่กว่าโปรแกรมรุ่นนี้ ต้องอัปเดตโปรแกรมก่อน")
	// ErrDoesNotFollow means that the pack is whole, but not a later version of the one the shop has:
	// one of the two is not from the project, or was given out by mistake.
	ErrDoesNotFollow = errors.New("แพ็กเกจไม่ต่อจากชุดที่ใช้อยู่")
)

const manifestFile = "manifest.json"

// manifest is the first file in the zip. It says what the pack is and which files make it whole.
type manifest struct {
	Format  int               `json:"format"`
	Version int               `json:"version"`
	Files   map[string]string `json:"files"` // name → SHA-256
}

var hexSum = regexp.MustCompile(`^[0-9a-f]{64}$`)

func fileName(version int) string { return fmt.Sprintf("drug-content-%d.zip", version) }

func checksum(data []byte) string {
	s := sha256.Sum256(data)
	return hex.EncodeToString(s[:])
}

// ParseLatest reads latest.json. Every program ever given out reads it, so its four values keep
// their meaning in every format, and values it does not know are left alone. File is only ever
// the name that belongs to the version, never another address.
func ParseLatest(data []byte) (Release, error) {
	var r Release
	if len(data) > maxAbout {
		return Release{}, errors.New("latest.json: ใหญ่ผิดปกติ")
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return Release{}, fmt.Errorf("latest.json: %w", err)
	}
	if !isVersion(r.Version) || r.Format < 1 || r.File != fileName(r.Version) || !hexSum.MatchString(r.SHA256) {
		return Release{}, errors.New("latest.json: เลขรุ่น เลขรูปแบบ ชื่อไฟล์ หรือ SHA-256 ไม่ถูก")
	}
	return r, nil
}

// ReadPack checks a pack and returns all of it, or an error and nothing. Downloads and files from
// a USB drive both come through here. announced is what latest.json said, nil for a file from USB:
// then nothing vouches for the file, and the caller shows the SHA-256 for the pharmacist to compare
// (ADR 0024).
//
// installed is the pack the shop has, with its whole list of changes, and nil when it has none. A
// number may not mean something else than it did there. Moves is what now leads to another ingredient
// all the same: the caller tells the pharmacist before an accepted rule speaks of another drug.
//
// The checksum shows that a file is whole, not who made it: packs are not signed.
func ReadPack(file []byte, installed *Pack, announced *Release) (*Pack, Moves, error) {
	p, err := readPack(file, installed, announced)
	if err != nil {
		return nil, Moves{}, err
	}
	moves, err := p.moves(installed)
	if err != nil {
		return nil, Moves{}, fmt.Errorf("ชุดที่ใช้อยู่: %w", err)
	}
	return p, moves, nil
}

func readPack(file []byte, installed *Pack, announced *Release) (*Pack, error) {
	// Before anything else: whatever is wrong with a newer format, the answer is a newer program.
	if announced != nil && announced.Format > Format {
		return nil, ErrNewerFormat
	}
	if len(file) > MaxPackSize {
		return nil, fmt.Errorf("แพ็กเกจใหญ่เกิน %d MB", MaxPackSize>>20)
	}
	sum := checksum(file)
	if announced != nil && announced.SHA256 != sum {
		return nil, errors.New("SHA-256 ของแพ็กเกจไม่ตรงกับ latest.json ไฟล์เสียหรือไม่ครบ")
	}
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		return nil, fmt.Errorf("เปิดไฟล์ zip ไม่ได้: %w", err)
	}
	m, err := readManifest(z)
	if err != nil {
		return nil, err
	}
	switch had := installed.version(); {
	case announced != nil && (announced.Version != m.Version || announced.Format != m.Format):
		return nil, errors.New("เลขรุ่นหรือเลขรูปแบบไม่ตรงกับ latest.json")
	case m.Version < had:
		return nil, fmt.Errorf("%w (รุ่น %d ใช้อยู่รุ่น %d)", ErrOlder, m.Version, had)
	case m.Version == had && sum != installed.SHA256:
		return nil, fmt.Errorf("%w: รุ่น %d เหมือนกันแต่เป็นคนละไฟล์", ErrDoesNotFollow, m.Version)
	}
	if err := hasItsFiles(z); err != nil {
		return nil, err
	}
	files, err := unpack(z)
	if err != nil {
		return nil, err
	}
	if err := m.lists(files); err != nil {
		return nil, err
	}
	p, err := parse(files)
	if err != nil {
		return nil, err
	}
	p.Release = Release{Version: m.Version, Format: m.Format, File: fileName(m.Version), SHA256: sum}
	if err := errors.Join(p.check(), p.complete()); err != nil {
		return nil, err
	}
	if err := p.follows(installed); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrDoesNotFollow, err)
	}
	return p, nil
}

// hasItsFiles looks at the directory of the zip only: the files of the format, each once, and no
// others. It comes before anything but the manifest is opened, because every entry takes time to open,
// also one that holds nothing, and a small zip has room for tens of thousands that share their data.
func hasItsFiles(z *zip.Reader) error {
	if known := len(columns) + 1; len(z.File) > known {
		return fmt.Errorf("ในแพ็กเกจมี %d ไฟล์ แต่รูปแบบนี้มีแค่ %d มีชื่อซ้ำหรือไฟล์ที่ไม่รู้จัก", len(z.File), known)
	}
	seen := map[string]bool{}
	for _, f := range z.File { // also refuses every path that leads somewhere else
		if columns[f.Name] == nil && f.Name != manifestFile {
			return fmt.Errorf("ไม่รู้จักไฟล์ %.40q ในแพ็กเกจ", f.Name)
		}
		if seen[f.Name] {
			return fmt.Errorf("ไฟล์ %.40q ในแพ็กเกจซ้ำ", f.Name)
		}
		seen[f.Name] = true
	}
	for name := range columns {
		if !seen[name] {
			return fmt.Errorf("ไม่มีไฟล์ %s", name)
		}
	}
	return nil
}

// unpack opens the files in memory, once hasItsFiles has passed. Nothing is written to a disk, and no more than maxExpanded
// comes out of it whatever the zip says about itself.
func unpack(z *zip.Reader) (map[string][]byte, error) {
	left := int64(maxExpanded)
	files := map[string][]byte{}
	for _, f := range z.File {
		data, err := readFile(f, left)
		if err != nil {
			return nil, fmt.Errorf("ไฟล์ %.40q ในแพ็กเกจ: %w", f.Name, err)
		}
		left -= int64(len(data))
		files[f.Name] = data
	}
	return files, nil
}

func readFile(f *zip.File, limit int64) ([]byte, error) {
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err // also when the size is not what the zip said
	}
	if int64(len(data)) > limit {
		return nil, errors.New("ขยายแล้วใหญ่ผิดปกติ")
	}
	return data, nil
}

// readManifest comes before the other files are opened, and looks at the format before the rest of
// it: a newer one may look different and be larger.
func readManifest(z *zip.Reader) (manifest, error) {
	var m manifest
	var first struct {
		Format int `json:"format"`
	}
	i := slices.IndexFunc(z.File, func(f *zip.File) bool { return f.Name == manifestFile })
	if i < 0 {
		return m, fmt.Errorf("ไม่มีไฟล์ %s", manifestFile)
	}
	data, err := readFile(z.File[i], maxAbout)
	if err != nil {
		return m, fmt.Errorf("%s: %w", manifestFile, err)
	}
	if err := json.Unmarshal(data, &first); err != nil {
		return m, fmt.Errorf("%s: %w", manifestFile, err)
	}
	if first.Format > Format {
		return m, ErrNewerFormat
	}
	if err := json.Unmarshal(data, &m, json.RejectUnknownMembers(true)); err != nil {
		return m, fmt.Errorf("%s: %w", manifestFile, err)
	}
	if m.Format < 1 || !isVersion(m.Version) {
		return m, fmt.Errorf("%s: เลขรูปแบบหรือเลขรุ่นไม่ถูก", manifestFile)
	}
	return m, nil
}

// lists checks that the manifest speaks of the files of the format and no others, and that they are whole.
func (m manifest) lists(files map[string][]byte) error {
	for name := range columns {
		if m.Files[name] != checksum(files[name]) {
			return fmt.Errorf("SHA-256 ของ %s ไม่ตรงกับ %s", name, manifestFile)
		}
	}
	if len(m.Files) != len(columns) {
		return fmt.Errorf("%s: รายชื่อไฟล์ไม่ตรงกับรูปแบบ", manifestFile)
	}
	return nil
}
