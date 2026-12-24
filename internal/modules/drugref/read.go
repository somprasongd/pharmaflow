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
)

var (
	// ErrOlder means the shop already has a later version.
	ErrOlder = errors.New("แพ็กเกจเก่ากว่ารุ่นที่ใช้อยู่")
	// ErrNewerFormat means only a newer program can read the pack.
	ErrNewerFormat = errors.New("แพ็กเกจใช้รูปแบบที่ใหม่กว่าโปรแกรมรุ่นนี้ ต้องอัปเดตโปรแกรมก่อน")
)

const manifestFile = "manifest.json"

// manifest is the first file in the zip. It says what the pack is and which files make it whole.
type manifest struct {
	Format  int               `json:"format"`
	Version int               `json:"version"`
	Files   map[string]string `json:"files"` // name → SHA-256
}

var (
	plainName = regexp.MustCompile(`^[a-z][a-z0-9_]*\.(csv|json)$`)
	hexSum    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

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
	if r.Version < 1 || r.Format < 1 || r.File != fileName(r.Version) || !hexSum.MatchString(r.SHA256) {
		return Release{}, errors.New("latest.json: เลขรุ่น เลขรูปแบบ ชื่อไฟล์ หรือ SHA-256 ไม่ถูก")
	}
	return r, nil
}

// ReadPack checks a pack and returns all of it, or an error and nothing. Downloads and files from
// a USB drive both come through here. installed is the version the shop has, empty when it has
// none. announced is what latest.json said, nil for a file from USB: then nothing vouches for the
// file, and the caller shows the SHA-256 for the pharmacist to compare (ADR 0024).
//
// The checksum shows that a file is whole, not who made it: packs are not signed.
func ReadPack(file []byte, installed Release, announced *Release) (*Pack, error) {
	if len(file) > MaxPackSize {
		return nil, fmt.Errorf("แพ็กเกจใหญ่เกิน %d MB", MaxPackSize>>20)
	}
	sum := checksum(file)
	if announced != nil {
		if announced.Format > Format {
			return nil, ErrNewerFormat
		}
		if announced.SHA256 != sum {
			return nil, errors.New("SHA-256 ของแพ็กเกจไม่ตรงกับ latest.json ไฟล์เสียหรือไม่ครบ")
		}
	}
	files, err := unpack(file)
	if err != nil {
		return nil, err
	}
	m, err := readManifest(files)
	if err != nil {
		return nil, err
	}
	switch {
	case announced != nil && (announced.Version != m.Version || announced.Format != m.Format):
		return nil, errors.New("เลขรุ่นหรือเลขรูปแบบไม่ตรงกับ latest.json")
	case m.Version < installed.Version:
		return nil, fmt.Errorf("%w (รุ่น %d ใช้อยู่รุ่น %d)", ErrOlder, m.Version, installed.Version)
	case m.Version == installed.Version && sum != installed.SHA256:
		return nil, fmt.Errorf("แพ็กเกจรุ่น %d นี้ไม่ใช่ไฟล์เดียวกับที่ใช้อยู่", m.Version)
	}
	p, err := parse(files)
	if err != nil {
		return nil, err
	}
	p.Release = Release{Version: m.Version, Format: m.Format, File: fileName(m.Version), SHA256: sum}
	if err := errors.Join(p.check(), p.complete()); err != nil {
		return nil, err
	}
	return p, nil
}

// unpack opens the zip in memory. Nothing is written to a disk, and no more than maxExpanded
// comes out of it whatever the zip says about itself.
func unpack(file []byte) (map[string][]byte, error) {
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		return nil, fmt.Errorf("เปิดไฟล์ zip ไม่ได้: %w", err)
	}
	if len(z.File) > maxFiles {
		return nil, errors.New("มีไฟล์ในแพ็กเกจมากผิดปกติ")
	}
	left := int64(maxExpanded)
	files := map[string][]byte{}
	for _, f := range z.File {
		if !plainName.MatchString(f.Name) {
			return nil, fmt.Errorf("ชื่อไฟล์ %.40q ในแพ็กเกจไม่ถูก", f.Name)
		}
		if _, twice := files[f.Name]; twice {
			return nil, fmt.Errorf("ไฟล์ %.40q ในแพ็กเกจซ้ำ", f.Name)
		}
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
	tooLarge := errors.New("ขยายแล้วใหญ่ผิดปกติ")
	if f.UncompressedSize64 > maxExpanded { // it says so itself
		return nil, tooLarge
	}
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
		return nil, tooLarge
	}
	return data, nil
}

// readManifest checks the format before anything else: a newer one may look different.
func readManifest(files map[string][]byte) (manifest, error) {
	var m manifest
	var first struct {
		Format int `json:"format"`
	}
	data, ok := files[manifestFile]
	if !ok {
		return m, fmt.Errorf("ไม่มีไฟล์ %s", manifestFile)
	}
	if len(data) > maxAbout {
		return m, fmt.Errorf("%s: ใหญ่ผิดปกติ", manifestFile)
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
	if m.Format < 1 || m.Version < 1 {
		return m, fmt.Errorf("%s: เลขรูปแบบหรือเลขรุ่นไม่ถูก", manifestFile)
	}
	for name := range files {
		if columns[name] == nil && name != manifestFile {
			return m, fmt.Errorf("ไม่รู้จักไฟล์ %.40q ในแพ็กเกจ", name)
		}
	}
	for name := range columns {
		data, ok := files[name]
		if !ok {
			return m, fmt.Errorf("ไม่มีไฟล์ %s", name)
		}
		if m.Files[name] != checksum(data) {
			return m, fmt.Errorf("SHA-256 ของ %s ไม่ตรงกับ %s", name, manifestFile)
		}
	}
	if len(m.Files) != len(columns) {
		return m, fmt.Errorf("%s: รายชื่อไฟล์ไม่ตรงกับรูปแบบ", manifestFile)
	}
	return m, nil
}
