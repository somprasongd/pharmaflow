package app

import (
	"os/exec"
	"path/filepath"
	"testing"
)

func link(t *testing.T, at, to string) {
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.FromSlash(at), filepath.FromSlash(to)).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}
