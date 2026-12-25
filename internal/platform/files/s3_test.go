package files

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// The example of AWS for a request with a query, with the account and the signature as they are published:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
func TestSignature(t *testing.T) {
	r, err := http.NewRequest(http.MethodGet, "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J", nil)
	if err != nil {
		t.Fatal(err)
	}
	// Not a secret of anybody: AWS made it up for that page. In one piece it would stop the search for real ones.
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
		if s, f := of(t, "http://127.0.0.1:1").place.(*s3).wait, Folder("x").place.(*folder).wait; s <= 0 || s > time.Minute || f <= 0 || f > time.Minute {
			t.Error("it waits for nothing", s, f)
		}
	})
	t.Run("files/S15 a removal that was given up", func(t *testing.T) {
		begun, answer := make(chan struct{}), make(chan struct{})
		var there atomic.Bool
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			if r.Method == http.MethodDelete {
				close(begun)
				select {
				case <-answer:
				case <-r.Context().Done():
				}
			}
			there.Store(r.Method == http.MethodPut)
			w.Header().Set("Content-Length", "0")
		}))
		defer server.Close()
		s := of(t, server.URL)
		ctx, stop := context.WithCancel(t.Context())
		go func() {
			<-begun
			stop()
		}()
		if err := s.Remove(ctx, nameOf(pdf)); !errors.Is(err, context.Canceled) || !errors.Is(err, ErrUnavailable) {
			t.Error(err)
		}
		stored := make(chan error, 1)
		go func() {
			_, err := s.Put(t.Context(), bytes.NewReader(pdf))
			stored <- err
		}()
		select {
		case err := <-stored:
			t.Error("it did not wait for the answer to the removal:", err)
		case <-time.After(200 * time.Millisecond):
			close(answer)
			if err := soon.From(t, "the new file", stored); err != nil || !there.Load() {
				t.Error("the old removal took the new file:", err)
			}
		}
	})
	t.Run("files/S11 cut without a word", func(t *testing.T) {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		go func() {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = http.ReadRequest(bufio.NewReader(conn))
			_, _ = conn.Write(append([]byte("HTTP/1.0 200 OK\r\n\r\n"), pdf[:20]...))
		}()
		if _, err := of(t, "http://"+l.Addr().String()).Open(t.Context(), nameOf(pdf)); !errors.Is(err, errStrange) || errors.Is(err, ErrDamaged) {
			t.Error(err)
		}
	})
	t.Run("files/S11 a slow line", func(t *testing.T) {
		const wait, pause, times = 500 * time.Millisecond, 50 * time.Millisecond, 20
		near, far := net.Pipe()
		defer far.Close()
		p := patient{near, wait}
		answer := make(chan error, 1)
		go func() { // waits for the answer from the beginning, as the client does
			_, err := p.Read(make([]byte, 1))
			answer <- err
		}()
		go func() {
			for range times {
				time.Sleep(pause)
				_, _ = far.Read(make([]byte, 1))
			}
			_, _ = far.Write([]byte{1})
		}()
		for range times {
			if _, err := p.Write([]byte{1}); err != nil {
				t.Fatal("it is given up while it goes on:", err)
			}
		}
		if err := soon.From(t, "the answer", answer); err != nil {
			t.Error("the answer is given up while the question goes on:", err)
		}
		if _, err := p.Write([]byte{1}); !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Error("nobody reads, and it waits:", err)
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
	for _, c := range []struct {
		stranger int
		want     error
	}{{403, nil}, {401, nil}, {200, errOpen}, {204, errOpen}, {500, ErrUnchecked}, {503, ErrUnchecked}, {429, ErrUnchecked}, {404, ErrUnchecked}, {307, ErrUnchecked}} {
		t.Run(fmt.Sprint("files/S12 S3 says ", c.stranger, " to a stranger"), func(t *testing.T) {
			s := of(t, pretend(t, func(*http.Request) int { return c.stranger }))
			err := s.Check(t.Context())
			if !errors.Is(err, c.want) || errors.Is(err, ErrUnavailable) != errors.Is(c.want, errOpen) {
				t.Error(err)
			}
			if all := listed(t, s); len(all) != 0 {
				t.Error("the file of the check is left")
			}
		})
	}
	t.Run("files/S12 the server stops during the check", func(t *testing.T) {
		ctx, stop := context.WithCancel(t.Context())
		s := of(t, pretend(t, func(*http.Request) int { stop(); return 403 }))
		if err := s.Check(ctx); err == nil {
			t.Error("it did not stop")
		}
		if all := listed(t, s); len(all) != 0 {
			t.Error("the file of the check is left")
		}
	})
}

// pretend is an S3 that keeps files for whoever has an account, and answers others with a status.
func pretend(t *testing.T, stranger func(*http.Request) int) string {
	t.Helper()
	var one sync.Mutex
	kept := map[string][]byte{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			w.WriteHeader(stranger(r))
			return
		}
		one.Lock()
		defer one.Unlock()
		name := strings.TrimPrefix(r.URL.Path, "/shop/")
		switch {
		case r.Method == http.MethodPut:
			kept[name], _ = io.ReadAll(r.Body)
		case r.Method == http.MethodDelete:
			delete(kept, name)
			w.WriteHeader(http.StatusNoContent)
		case r.URL.RawQuery != "":
			_, _ = io.WriteString(w, "<ListBucketResult>")
			for name := range kept {
				_, _ = io.WriteString(w, "<Contents><Key>"+name+"</Key></Contents>")
			}
			_, _ = io.WriteString(w, "</ListBucketResult>")
		default:
			_, _ = w.Write(kept[name])
		}
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func TestWhereFilesGo(t *testing.T) {
	t.Run("files/S11 not through the proxy of the machine", func(t *testing.T) {
		if s := of(t, "http://rustfs:9000").place.(*s3); s.client.Transport.(*http.Transport).Proxy != nil {
			t.Error("it asks for a proxy")
		}
	})
	t.Run("files/S13 http to a name that is far away", func(t *testing.T) {
		s := of(t, "http://rustfs:9000")
		s.place.(*s3).bucket = "http://203.0.113.5:9/shop" // as if the name had led there
		if _, err := s.Open(t.Context(), nameOf(pdf)); !errors.Is(err, ErrPlain) || !errors.Is(err, ErrUnavailable) {
			t.Error(err)
		}
		for address, want := range map[string]error{"127.0.0.1:1": nil, "10.1.2.3:1": nil, "[::1]:1": nil, "[fd00::1]:1": nil, "[::ffff:192.168.1.5]:1": nil,
			"203.0.113.5:1": ErrPlain, "[::ffff:203.0.113.5]:1": ErrPlain, "[2001:db8::1]:1": ErrPlain, "?": ErrPlain} {
			if err := onlyNear("tcp", address, nil); !errors.Is(err, want) {
				t.Error(address, err)
			}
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
		"http://3405803781:9000/shop":                 ErrPlain, // 203.0.113.5 written as one number
		"http://0xcb007105:9000/shop":                 ErrPlain,
		"http://0313.0.0161.05/shop":                  ErrPlain,
		"http://[::ffff:203.0.113.5]:9000/shop":       ErrPlain,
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

// rustFS is the server of the tests, for amd64 and arm64: always this one, also when the name gets another. The version
// is the one that docs/design/08-tech-stack.md names as tried.
const rustFS = "rustfs/rustfs:1.0.1@sha256:1803faef57627e2d9c2e7d89d655d712ddded5389040054987163043fecb6a3c"

// server returns the address and the account of an empty S3 server: the one that the settings name, or one in a
// container of our own that is gone after the test.
func server(t *testing.T) (address, account, secret string) {
	t.Helper()
	address = os.Getenv("PF_TEST_S3_URL")
	if address != "" {
		return address, os.Getenv("PF_TEST_S3_KEY_ID"), os.Getenv("PF_TEST_S3_SECRET")
	}
	account, secret = strings.ToLower(rand.Text()), rand.Text()
	docker := func(args ...string) (string, error) {
		command := exec.Command("docker", args...) //nolint:gosec // a test starts and removes its own server: the arguments are constants and the id that Docker gave
		command.Env = append(os.Environ(), "RUSTFS_ACCESS_KEY="+account, "RUSTFS_SECRET_KEY="+secret)
		var out bytes.Buffer
		command.Stdout, command.Stderr = &out, &out
		if err := command.Start(); err != nil {
			return "", err
		}
		defer time.AfterFunc(5*time.Minute, func() { _ = command.Process.Kill() }).Stop() // it may have to fetch the server first
		err := command.Wait()
		return strings.TrimSpace(out.String()), err
	}
	// It ends by itself when the test is killed, and --rm also removes its data.
	out, err := docker("run", "--detach", "--rm", "--publish", "127.0.0.1::9000", "--env", "RUSTFS_ACCESS_KEY", "--env", "RUSTFS_SECRET_KEY",
		"--label", "pharmaflow.test=files", "--entrypoint", "timeout", rustFS, "600", "/entrypoint.sh", "rustfs")
	id := regexp.MustCompile(`(?m)^[0-9a-f]{64}$`).FindString(out)
	if err != nil || id == "" {
		t.Fatalf("the tests with a real S3 server did not run: start Docker, or set PF_TEST_S3_URL to an empty test server (see .env.example): %v\n%s", err, out)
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
		if os.Getenv("PF_TEST_S3_URL") == "" {
			return // the server goes, and the bucket with it
		}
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
	t.Run("files/S12 a stranger may do one thing", func(t *testing.T) {
		policy := func(method, action, on string) {
			t.Helper()
			var text []byte
			if action != "" {
				text = fmt.Appendf(nil, `{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":["*"]},"Action":["s3:%s"],"Resource":["arn:aws:s3:::%s%s"]}]}`, action, bucket, on)
			}
			if _, err := real.call(t.Context(), method, "", url.Values{"policy": {""}}, text); err != nil {
				t.Fatal(err)
			}
		}
		for action, on := range map[string]string{"GetObject": "/*", "PutObject": "/*", "DeleteObject": "/*", "ListBucket": ""} {
			policy(http.MethodPut, action, on)
			if err := s.Check(t.Context()); !errors.Is(err, errOpen) {
				t.Errorf("%s: %v", action, err)
			}
		}
		policy(http.MethodDelete, "", "")
		if err := s.Check(t.Context()); err != nil {
			t.Error("after that:", err)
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
			first = cmp.Or(first, soon.From(t, "one of the files", failed))
		}
		if first != nil {
			t.Fatal(first)
		}
		if after := len(listed(t, s)); after != before+many {
			t.Errorf("%d files, want %d", after, before+many)
		}
	})
}
