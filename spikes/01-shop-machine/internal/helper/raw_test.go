//go:build windows

package helper

import (
	"bytes"
	"os"
	"testing"
	"time"
)

// The drawer pulse must pass the Windows spooler unchanged. PF_RAW_PRINTER is a printer whose port is the file
// PF_RAW_FILE; sandbox/test.ps1 makes one. "Microsoft Print to PDF" cannot be used: its driver drops raw data.
func TestRawBytesThroughSpooler(t *testing.T) {
	printer, file := os.Getenv("PF_RAW_PRINTER"), os.Getenv("PF_RAW_FILE")
	if printer == "" {
		t.Skip("PF_RAW_PRINTER is not set")
	}
	want := []byte{0x1b, 0x70, 0, 25, 250}
	if err := rawPrint(printer, "test", want, ""); err != nil {
		t.Fatal(err)
	}
	var got []byte
	for range 100 {
		if got, _ = os.ReadFile(file); len(got) > 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("got % x", got)
	}
}
