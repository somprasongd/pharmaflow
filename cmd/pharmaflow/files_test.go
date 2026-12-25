package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Every test here keeps files in a folder of its own run, whatever the settings of this machine or .env say.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "pharmaflow-files-") // for this account only
	if err != nil {
		panic(err)
	}
	for _, setting := range os.Environ() {
		if name, _, _ := strings.Cut(setting, "="); strings.HasPrefix(name, "PF_FILES_") {
			_ = os.Unsetenv(name)
		}
	}
	_ = os.Setenv("PF_FILES_DIR", dir)
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func TestSettingsOfTheStorage(t *testing.T) {
	const address, account, code, region = "PF_FILES_S3_URL", "PF_FILES_S3_KEY_ID", "PF_FILES_S3_SECRET", "PF_FILES_S3_REGION"
	who := strings.Join([]string{"made-up-account", "made-up-secret"}, ":")
	for name, c := range map[string]struct {
		set    map[string]string
		screen []string
		log    string
	}{
		"both": {map[string]string{"PF_FILES_DIR": "/somewhere", address: "https://files.example/shop", account: "made-up-account", code: "made-up-secret"},
			[]string{"PF_FILES_DIR", "PF_FILES_S3_"}, "files: both a folder and S3 are set, choose one"},
		"both, with a region alone": {map[string]string{"PF_FILES_DIR": "/somewhere", region: "x"}, []string{"PF_FILES_DIR", "PF_FILES_S3_"}, "files: both a folder and S3 are set, choose one"},
		"no account":                {map[string]string{address: "https://files.example/shop", code: "made-up-secret"}, []string{"ยังไม่ได้ตั้ง " + account}, "main.missing"},
		"no secret":                 {map[string]string{address: "https://files.example/shop", account: "made-up-account"}, []string{"ยังไม่ได้ตั้ง " + code}, "main.missing"},
		"an account alone":          {map[string]string{account: "made-up-account", code: "made-up-secret"}, []string{"ยังไม่ได้ตั้ง " + address}, "main.missing"},
		"no bucket":                 {map[string]string{address: "https://" + who + "@files.example", account: "x", code: "x"}, []string{address, "https://เครื่อง:พอร์ต/ชื่อ-bucket"}, "files: the address of the S3 storage is wrong"},
		"http over the network":     {map[string]string{address: "http://files.example/shop", account: "made-up-account", code: "made-up-secret"}, []string{address, "https"}, "files: http is only for this machine and a private network"},
		"a secret of two lines":     {map[string]string{address: "https://files.example/shop", account: "made-up-account", code: "made-up-secret\nx"}, []string{code, account, region}, "files: the account, the secret or the region of S3 is wrong"},
	} {
		t.Run("files/S13 "+name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			t.Setenv("PF_DATABASE_URL", "") // the settings of the files are read first
			for _, name := range []string{"PF_FILES_DIR", address, account, code, region} {
				t.Setenv(name, c.set[name])
			}
			var screen bytes.Buffer
			if code := run(aMinute(t), []string{"serve"}, io.Discard, &screen); code != 1 {
				t.Error("exit code", code)
			}
			for _, want := range c.screen {
				if !strings.Contains(screen.String(), want) {
					t.Errorf("%s is not on the screen: %s", want, &screen)
				}
			}
			text := read(t, dir)
			if !strings.Contains(text, c.log) {
				t.Errorf("%s is not in the log: %s", c.log, text)
			}
			for _, no := range []string{"made-up-account", "made-up-secret"} {
				if strings.Contains(screen.String()+text, no) {
					t.Errorf("%s is shown: %s %s", no, &screen, text)
				}
			}
		})
	}
	t.Run("files/S13 nothing is set", func(t *testing.T) {
		for _, name := range []string{"PF_FILES_DIR", address, account, code, region} {
			t.Setenv(name, "")
		}
		t.Setenv("ProgramData", `D:\Data`)
		want := "/var/lib/pharmaflow/files"
		if runtime.GOOS == "windows" {
			want = `D:\Data\PharmaFlow\files`
		}
		if _, err := storage(); err != nil || filesFolder() != want {
			t.Error(filesFolder(), err)
		}
	})
}

func TestServeWithoutTheStorage(t *testing.T) {
	const bad = `"the storage of pictures and files is not in order. The shop can sell without it"`
	good := `"pictures and files can be kept and opened. Of what others may do, only this was tried and is refused: in a folder, that another account changes it or opens a file; in S3, that somebody without an account opens, lists, writes or removes one"`
	if runtime.GOOS == "windows" {
		good = `"it is not known whether others can get at the pictures and files"`
	}
	address, _, _ := prepared(t)
	at, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal("the address cannot be read")
	}
	if _, err := db.Migrate(t.Context(), dbtest.As(t, at.Database, "pharmaflow_owner")); err != nil {
		t.Fatal(err)
	}
	silent := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	}))
	// The question of the check goes on when the server has stopped, and Close waits a minute for it.
	defer func() { silent.CloseClientConnections(); silent.Close() }()
	folder := filepath.Join(t.TempDir(), "files")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name string
		set  map[string]string
		want []string // nothing: the server is stopped while it still asks
	}{
		{"a good folder", map[string]string{"PF_FILES_DIR": folder}, []string{good}},
		{"no folder", map[string]string{"PF_FILES_DIR": filepath.Join(folder, "missing")}, []string{bad, "there is no such folder"}},
		{"S3 is off", map[string]string{"PF_FILES_S3_URL": "http://127.0.0.1:1/shop"}, []string{bad, "S3 does not answer"}},
		{"S3 is silent", map[string]string{"PF_FILES_S3_URL": silent.URL + "/shop"}, nil},
	} {
		t.Run("files/S12 "+c.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			t.Setenv("PF_DATABASE_URL", asServer(t, at.Database))
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			listen := l.Addr().String()
			_ = l.Close()
			t.Setenv("PF_LISTEN", listen)
			t.Setenv("PF_FILES_DIR", "")
			if c.set["PF_FILES_S3_URL"] != "" {
				t.Setenv("PF_FILES_S3_KEY_ID", "made-up-account")
				t.Setenv("PF_FILES_S3_SECRET", "made-up-secret")
			}
			for name, value := range c.set {
				t.Setenv(name, value)
			}
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			ended := make(chan int, 1)
			go func() { ended <- run(ctx, []string{"serve"}, io.Discard, io.Discard) }()
			waitFor(t, "an answer", func() bool {
				answer, err := browser.Get("http://" + listen + "/api/health")
				if err != nil {
					return false
				}
				_ = answer.Body.Close()
				return answer.StatusCode == http.StatusOK
			})
			for _, want := range c.want {
				waitFor(t, want, func() bool { return strings.Contains(read(t, dir), want) })
			}
			stop()
			if code := soon.From(t, "the end of the server", ended); code != 0 {
				t.Error("exit code", code)
			}
			if text := read(t, dir); c.want == nil && strings.Contains(text, bad) || strings.Contains(text, "made-up") {
				t.Error(text)
			}
		})
	}
	if left, err := os.ReadDir(folder); err != nil || len(left) != 0 {
		t.Error("files/S12 the check left a file:", err)
	}
}

// browser asks our server. One that takes the question and says nothing may not hold up a test for ever.
var browser = http.Client{Timeout: time.Minute}

func waitFor(t *testing.T, what string, there func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); !there(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("it does not come: ", what)
		}
	}
}
