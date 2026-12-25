package files

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
	"time"
)

// The example of AWS for a request with a query, with the account and the signature as they are published:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
func TestSignature(t *testing.T) {
	r, err := http.NewRequest(http.MethodGet, "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J", nil)
	if err != nil {
		t.Fatal(err)
	}
	account, secret := "AKIAIOSFODNN7"+"EXAMPLE", "wJalrXUtnFEMI/K7MDENG/"+"bPxRfiCYEXAMPLEKEY"
	signature("us-east-1", account, secret)(r, nameOf(nil), time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC))
	if got := r.Header.Get("Authorization"); !strings.HasSuffix(got, "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7") {
		t.Error("files/S10", got)
	}
}

const (
	madeUpAccount = "MADEUPACCOUNT"
	madeUpSecret  = "made-up-secret"
)

// of is a storage in a bucket of a server that is not a real S3.
func of(t *testing.T, address string) *Store {
	t.Helper()
	s, err := S3(address+"/shop", "us-east-1", madeUpAccount, madeUpSecret)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func says(status int, code string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = fmt.Fprintf(w, `<?xml version="1.0"?><Error><Code>%s</Code><Message>%s %s</Message><AWSAccessKeyId>%s</AWSAccessKeyId></Error>`, code, madeUpAccount, madeUpSecret, madeUpAccount)
	}
}

func TestS3ThatDoesNotWork(t *testing.T) {
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("files/S11 it went where the answer said") }))
	defer elsewhere.Close()
	for _, c := range []struct {
		name   string
		answer http.HandlerFunc // nil: nobody listens
		want   error
	}{
		{"nobody listens", nil, errNoAnswer},
		{"silent", func(_ http.ResponseWriter, r *http.Request) { _, _ = io.Copy(io.Discard, r.Body); <-r.Context().Done() }, errNoAnswer},
		{"less than it announced", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Length", "100")
			_, _ = w.Write(pdf[:10])
		}, errNoAnswer},
		{"hangs up", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, errNoAnswer},
		{"an error", says(500, "InternalError"), errBusy},
		{"busy", says(503, "SlowDown"), errBusy},
		{"full", says(507, "XMinioStorageFull"), errFull},
		{"an unknown account", says(403, "InvalidAccessKeyId"), errLogin},
		{"a wrong secret", says(403, "SignatureDoesNotMatch"), errLogin},
		{"no right", says(403, "AccessDenied"), errRight},
		{"another clock", says(403, "RequestTimeTooSkewed"), errClock},
		{"no bucket", says(404, "NoSuchBucket"), errNoBucket},
		{"not S3", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404); _, _ = w.Write([]byte("<html>404")) }, errStrange},
		{"another region", says(400, "AuthorizationHeaderMalformed"), errRegion},
		{"sends us elsewhere", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", elsewhere.URL)
			w.WriteHeader(http.StatusTemporaryRedirect)
		}, errRegion},
	} {
		t.Run("files/S11 "+c.name, func(t *testing.T) {
			address := "http://127.0.0.1:1"
			if c.answer != nil {
				server := httptest.NewServer(c.answer)
				defer server.Close()
				address = server.URL
			}
			s := of(t, address)
			s.place.(*s3).wait = 300 * time.Millisecond
			_, open := s.Open(t.Context(), nameOf(pdf))
			_, put := s.Put(t.Context(), bytes.NewReader(pdf))
			_, key, secret := s.PutSecret(t.Context(), bytes.NewReader(pdf))
			var list error
			for _, err := range s.List(t.Context()) {
				list = err
			}
			calls := map[string]error{"open": open, "put": put, "put secret": secret, "list": list, "remove": s.Remove(t.Context(), nameOf(pdf)), "check": s.Check(t.Context())}
			for call, err := range calls {
				if c.name == "less than it announced" && strings.HasPrefix(call, "put") && err == nil {
					continue // the status said that it is stored
				}
				if !errors.Is(err, c.want) || !errors.Is(err, ErrUnavailable) || errors.Is(err, ErrMissing) || errors.Is(err, ErrDamaged) {
					t.Errorf("%s: %v", call, err)
				}
				for _, text := range []string{fmt.Sprintf("%v %+v %#v", err, err, err), logged(t, err)} {
					if strings.Contains(text, madeUpAccount) || strings.Contains(text, madeUpSecret) {
						t.Errorf("%s shows the account: %s", call, text)
					}
				}
			}
			if key.Bytes() != nil && secret != nil {
				t.Error("a key for a file that is not stored")
			}
		})
	}
	t.Run("files/S11 the real times", func(t *testing.T) {
		if wait := of(t, "http://127.0.0.1:1").place.(*s3).wait; wait <= 0 || wait > time.Minute {
			t.Error("a call may take", wait)
		}
	})
	t.Run("files/S11 a certificate that nobody knows", func(t *testing.T) {
		server := httptest.NewUnstartedServer(says(500, ""))
		server.Config.ErrorLog = stdlog.New(io.Discard, "", 0) // it complains about us
		server.StartTLS()
		defer server.Close()
		if _, err := of(t, server.URL).Open(t.Context(), nameOf(pdf)); !errors.Is(err, errCertified) {
			t.Error(err)
		}
	})
	t.Run("files/S9 more than one page", func(t *testing.T) {
		const more = "a+b/c= d"
		page := func(files []string, rest string) string {
			text := "<ListBucketResult>"
			for _, name := range files {
				text += "<Contents><Key>" + name + "</Key><LastModified>2026-12-25T01:02:03.000Z</LastModified></Contents>"
			}
			return text + rest + "</ListBucketResult>"
		}
		one, two := nameOf([]byte("1")), nameOf([]byte("2"))
		endless := false
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next := "<IsTruncated>true</IsTruncated><NextContinuationToken>" + more + "</NextContinuationToken>"
			switch token := r.URL.Query().Get("continuation-token"); {
			case strings.Contains(r.URL.RawQuery, "+"):
				t.Error("a space is written as a plus:", r.URL.RawQuery)
			case token == "" || endless:
				_, _ = io.WriteString(w, page([]string{one, "notes.txt", "folder/" + two}, next))
			case token == more:
				_, _ = io.WriteString(w, page([]string{two}, "<IsTruncated>false</IsTruncated>"))
			default:
				t.Error("another page:", token)
			}
		}))
		defer server.Close()
		all := listed(t, of(t, server.URL))
		if len(all) != 2 || all[one].IsZero() || all[two].IsZero() {
			t.Error(all)
		}
		endless = true
		var last error
		for _, err := range of(t, server.URL).List(t.Context()) {
			last = err
		}
		if !errors.Is(last, errStrange) {
			t.Error("a list without an end:", last)
		}
	})
	t.Run("files/S12 everybody may read the bucket", func(t *testing.T) {
		var stored []byte
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodPut {
				stored, _ = io.ReadAll(r.Body)
			}
			_, _ = w.Write(stored)
		}))
		defer server.Close()
		if err := of(t, server.URL).Check(t.Context()); !errors.Is(err, errOpen) {
			t.Error(err)
		}
	})
}

func TestSettingsOfS3(t *testing.T) {
	for _, address := range []string{
		"https://s3.ap-southeast-1.amazonaws.com/my-shop", "https://files.example:9000/shop/", "https://files.example:443/shop", "http://localhost:9000/shop",
		"http://127.0.0.1:9000/shop", "http://[::1]:9000/shop", "http://192.168.1.5:9000/shop", "http://rustfs:9000/shop",
	} {
		if s, err := S3(address, "us-east-1", "a", "b"); err != nil {
			t.Errorf("files/S13 %s: %v", address, err)
		} else if bucket := s.place.(*s3).bucket; strings.HasSuffix(bucket, "/") || strings.Contains(bucket, ":443") {
			t.Errorf("files/S13 %s became %s", address, bucket)
		}
	}
	for address, want := range map[string]error{
		"":                                            ErrAddress,
		"files.example/shop":                          ErrAddress,
		"s3://shop":                                   ErrAddress,
		"https://files.example":                       ErrAddress,
		"https://files.example/":                      ErrAddress,
		"https://files.example/a/shop":                ErrAddress,
		"https://files.example/../shop":               ErrAddress,
		"https://files.example/Shop":                  ErrAddress,
		"https://me:secret@files.example/":            ErrAddress,
		"https://me:secret@files.example/shop":        ErrAddress,
		"https://files.example/shop?secret=x":         ErrAddress,
		"https://files.example/shop#x":                ErrAddress,
		"https://files.example:port/shop":             ErrAddress,
		"http://files.example/shop":                   ErrPlain,
		"http://203.0.113.5:9000/shop":                ErrPlain,
		"http://s3.ap-southeast-1.amazonaws.com/shop": ErrPlain,
	} {
		if _, err := S3(address, "us-east-1", "a", "b"); !errors.Is(err, want) || strings.Contains(err.Error(), "secret") {
			t.Errorf("files/S13 %s: %v, want %v", address, err, want)
		}
	}
	for _, c := range [][3]string{{"", "a", "b"}, {"us east", "a", "b"}, {"us-east-1", "", "b"}, {"us-east-1", "a", ""}, {"us-east-1", "a/b", "b"}, {"us-east-1", "a", "b\n"}, {"us-east-1", "a\r\nX: y", "b"}} {
		if _, err := S3("https://files.example/shop", c[0], c[1], c[2]); !errors.Is(err, ErrAccount) {
			t.Errorf("files/S13 %q: %v", c, err)
		}
	}
}

// rustFS is the server of the tests. The version is the one that docs/design/08-tech-stack.md names as tried.
const rustFS = "rustfs/rustfs:1.0.1"

// server returns the address and the account of an empty S3 server: the one that the settings name, or one in a
// container of our own that is gone after the test.
func server(t *testing.T) (address, account, secret string) {
	t.Helper()
	address = os.Getenv("PF_TEST_S3_URL")
	if address == "none" {
		t.Skip("PF_TEST_S3_URL is none: nothing here was tried with a real S3 server")
	}
	if address != "" {
		return address, os.Getenv("PF_TEST_S3_KEY_ID"), os.Getenv("PF_TEST_S3_SECRET")
	}
	account, secret = strings.ToLower(rand.Text()), rand.Text()
	docker := func(args ...string) (string, error) {
		command := exec.Command("docker", args...) //nolint:gosec // a test starts and removes its own server: the arguments are constants and the id that Docker gave
		command.Env = append(os.Environ(), "RUSTFS_ACCESS_KEY="+account, "RUSTFS_SECRET_KEY="+secret)
		out, err := command.CombinedOutput()
		return strings.TrimSpace(string(out)), err
	}
	// It ends by itself when the test is killed, and --rm also removes its data.
	out, err := docker("run", "--detach", "--rm", "--publish", "127.0.0.1::9000", "--env", "RUSTFS_ACCESS_KEY", "--env", "RUSTFS_SECRET_KEY",
		"--label", "pharmaflow.test=files", "--entrypoint", "timeout", rustFS, "300", "/entrypoint.sh", "rustfs")
	id := regexp.MustCompile(`(?m)^[0-9a-f]{64}$`).FindString(out)
	if err != nil || id == "" {
		t.Fatalf("the tests with a real S3 server did not run: start Docker, or set PF_TEST_S3_URL (see .env.example): %v\n%s", err, out)
	}
	t.Cleanup(func() {
		if out, err := docker("rm", "--force", "--volumes", id); err != nil {
			t.Error("the container is left behind:", id, out)
		}
	})
	port, err := docker("port", id, "9000/tcp")
	if err != nil {
		t.Fatal(port)
	}
	return "http://" + port, account, secret
}

func TestRealS3(t *testing.T) {
	address, account, secret := server(t)
	bucket := "pf-test-" + strings.ToLower(rand.Text())
	s, err := S3(address+"/"+bucket, "us-east-1", account, secret)
	if err != nil {
		t.Fatal(err)
	}
	real := s.place.(*s3)
	for end := time.Now().Add(time.Minute); ; time.Sleep(200 * time.Millisecond) { // it takes a moment to start
		if err := s.Check(t.Context()); errors.Is(err, errNoBucket) {
			break
		} else if time.Now().After(end) {
			t.Fatal("files/S12 it does not say that there is no bucket: ", err)
		}
	}
	if _, err := real.call(t.Context(), http.MethodPut, "", nil, nil); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx := context.Background() // that of the test has ended
		for file, err := range s.List(ctx) {
			if err == nil {
				err = s.Remove(ctx, file.Name)
			}
			if err != nil {
				t.Error(err)
			}
		}
		if _, err := real.call(ctx, http.MethodDelete, "", nil, nil); err != nil {
			t.Error("the bucket is left behind:", bucket, err)
		}
	})
	behaves(t, s, "files/S10")

	t.Run("files/S10 what the server refuses", func(t *testing.T) {
		other := func(account, secret string) error {
			s, err := S3(address+"/"+bucket, "us-east-1", account, secret)
			if err != nil {
				t.Fatal(err)
			}
			return s.Check(t.Context())
		}
		if err := other(account, secret+"x"); !errors.Is(err, errLogin) {
			t.Error("a wrong secret:", err)
		}
		if err := other("nobody", secret); !errors.Is(err, errLogin) {
			t.Error("a wrong account:", err)
		}
		// Half a file, or another one than was signed, does not get the name.
		half := []byte("this file is never stored as a whole")
		r, err := http.NewRequestWithContext(t.Context(), http.MethodPut, real.bucket+"/"+nameOf(half), bytes.NewReader(half[:20]))
		if err != nil {
			t.Fatal(err)
		}
		real.sign(r, nameOf(half), time.Now().UTC())
		answer, err := real.client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		_ = answer.Body.Close()
		if err := s.Verify(t.Context(), nameOf(half)); !errors.Is(err, ErrMissing) {
			t.Errorf("half a file has the name (status %d): %v", answer.StatusCode, err)
		}
	})
	t.Run("files/S10 the check finds nothing wrong and leaves nothing", func(t *testing.T) {
		before := len(listed(t, s))
		if err := s.Check(t.Context()); err != nil {
			t.Error(err)
		}
		if after := len(listed(t, s)); after != before {
			t.Error(before, "files became", after)
		}
	})
	t.Run("files/S10 more files than one page of the server", func(t *testing.T) {
		before := len(listed(t, s))
		const many = 1005
		work := make(chan int)
		failed := make(chan error, many)
		for range 8 {
			go func() {
				for i := range work {
					data := fmt.Append(nil, i)
					failed <- s.place.put(t.Context(), nameOf(data), data)
				}
			}()
		}
		go func() {
			defer close(work)
			for i := range many {
				work <- i
			}
		}()
		var first error
		for range many {
			first = cmp.Or(first, <-failed)
		}
		if first != nil {
			t.Fatal(first)
		}
		if after := len(listed(t, s)); after != before+many {
			t.Errorf("%d files, want %d", after, before+many)
		}
	})
}
