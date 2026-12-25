package files

import (
	"bytes"
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"iter"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// What can be wrong with the settings of S3.
var (
	ErrAddress = errors.New("ที่อยู่ต้องเป็น https://เครื่อง:พอร์ต/ชื่อ-bucket และไม่มีบัญชี ตัวเลือก หรือส่วนอื่น")
	ErrPlain   = errors.New("http ใช้ได้เฉพาะเครื่องนี้ เลขเครือข่ายภายใน หรือชื่อเครื่องที่ไม่มีจุด เช่นใน Docker Compose นอกนั้นต้องเป็น https")
	ErrAccount = errors.New("บัญชี รหัส หรือ region ว่าง มีช่องว่าง หรือมีอักขระที่ใช้ไม่ได้")
)

var (
	bucketName = regexp.MustCompile(`^/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/?$`)
	hostName   = regexp.MustCompile(`^[A-Za-z0-9.:\[\]-]+$`)
	plainName  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]*$`) // a number would be an address
	regionName = regexp.MustCompile(`^[A-Za-z0-9-]{1,40}$`)
	accountID  = regexp.MustCompile(`^[!-+\--.0-~]{1,128}$`) // no comma and no slash: they have a meaning in the signature
	secretText = regexp.MustCompile(`^[!-~]{1,128}$`)
)

// s3 keeps every file as an object in one bucket, with the five calls that this needs and no library: they are fewer
// lines than the setup of one (docs/design/08-tech-stack.md section 11).
type s3 struct {
	bucket string // its address, without a slash at the end
	client *http.Client
	wait   time.Duration // without a byte in either direction. A slow line takes the time that it needs
	sign   signer        // a function, so that printing an s3 does not show the account
	turns  turns
}

type signer func(r *http.Request, hash string, now time.Time)

// S3 is a storage in a bucket of a server with the S3 protocol, such as RustFS. The bucket is for this program alone,
// and nobody else may read it.
func S3(address, region, account, secret string) (*Store, error) {
	at, err := url.Parse(address)
	if err != nil || at.Scheme != "https" && at.Scheme != "http" || at.User != nil || at.RawQuery != "" || at.ForceQuery || at.Fragment != "" ||
		at.Hostname() == "" || !hostName.MatchString(at.Host) || !bucketName.MatchString(at.Path) {
		return nil, ErrAddress // the cause can hold the address, and somebody may have put a secret in it
	}
	if ip, err := netip.ParseAddr(at.Hostname()); at.Scheme == "http" && (err == nil && !near(ip) || err != nil && !plainName.MatchString(at.Hostname())) {
		return nil, ErrPlain
	}
	if !regionName.MatchString(region) || !accountID.MatchString(account) || !secretText.MatchString(secret) {
		return nil, ErrAccount
	}
	if at.Port() == map[string]string{"https": "443", "http": "80"}[at.Scheme] { // it would not be in the signature of the server
		at.Host = strings.TrimSuffix(at.Host, ":"+at.Port())
	}
	s := &s3{bucket: at.Scheme + "://" + at.Host + strings.TrimSuffix(at.Path, "/"), wait: time.Minute, sign: signature(region, account, secret),
		turns: turns{why: errNoAnswer, wait: time.Hour}} // a call ends by itself when nothing moves
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	if at.Scheme == "http" {
		dialer.Control = onlyNear
	}
	s.client = &http.Client{
		// It never goes where the answer says, nor through the proxy of the machine: that would read what is sent with http.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DisableCompression: true, TLSHandshakeTimeout: 5 * time.Second, IdleConnTimeout: 30 * time.Second, // less than wait
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				conn, err := dialer.DialContext(ctx, network, address)
				if err != nil {
					return nil, err
				}
				return patient{conn, s.wait}, nil
			},
		},
	}
	return &Store{place: s, whole: make(chan struct{}, 1)}, nil
}

// near is an address that no other network lies between: this machine or a private one.
func near(ip netip.Addr) bool { return ip.Unmap().IsLoopback() || ip.Unmap().IsPrivate() }

// onlyNear looks at the address that a name turned out to have, before anything is sent there.
func onlyNear(_, address string, _ syscall.RawConn) error {
	if at, err := netip.ParseAddrPort(address); err != nil || !near(at.Addr()) {
		return ErrPlain
	}
	return nil
}

// patient is a connection that ends when nothing moves for so long, in either direction.
type patient struct {
	net.Conn
	wait time.Duration
}

func (p patient) Read(b []byte) (int, error) {
	_ = p.SetDeadline(time.Now().Add(p.wait)) // when this fails, so does Read
	return p.Conn.Read(b)
}

func (p patient) Write(b []byte) (int, error) {
	_ = p.SetDeadline(time.Now().Add(p.wait))
	return p.Conn.Write(b)
}

func (s *s3) put(ctx context.Context, name string, data []byte) error {
	return s.turns.in(ctx, name, func(func()) error {
		// S3 compares what it got with the hash in the signature, and shows an object only when it is whole.
		_, err := s.call(ctx, http.MethodPut, name, nil, data)
		return err
	})
}

func (s *s3) open(ctx context.Context, name string) ([]byte, error) {
	var data []byte
	if err := s.turns.in(ctx, name, func(func()) (err error) {
		data, err = s.call(ctx, http.MethodGet, name, nil, nil)
		return err
	}); err != nil {
		return nil, err
	}
	return data, nil
}

func (s *s3) remove(ctx context.Context, name string, start func() error) error {
	return s.turns.in(ctx, name, func(func()) error {
		if err := start(); err != nil {
			return err
		}
		// Also when the caller is gone: only an answer tells that S3 will not remove it later.
		_, err := s.call(context.WithoutCancel(ctx), http.MethodDelete, name, nil, nil)
		if errors.Is(err, ErrMissing) {
			return nil
		}
		return err
	})
}

func (s *s3) list(ctx context.Context) iter.Seq2[Kept, error] {
	return func(yield func(Kept, error) bool) {
		next := ""
		for {
			query := url.Values{"list-type": {"2"}}
			if next != "" {
				query.Set("continuation-token", next)
			}
			text, err := s.call(ctx, http.MethodGet, "", query, nil)
			var page struct {
				XMLName  xml.Name `xml:"ListBucketResult"`
				Contents []struct {
					Key          string
					LastModified time.Time
				}
				IsTruncated           bool
				NextContinuationToken string
			}
			if err == nil {
				if err = xml.Unmarshal(text, &page); err != nil {
					err = &trouble{errStrange, err}
				} else if page.IsTruncated && (page.NextContinuationToken == "" || page.NextContinuationToken == next) {
					err = &trouble{errStrange, nil} // it would never end, or end too early
				}
			}
			if err != nil {
				yield(Kept{}, err)
				return
			}
			for _, o := range page.Contents {
				if names.MatchString(o.Key) && !yield(Kept{o.Key, o.LastModified}, nil) {
					return
				}
			}
			if !page.IsTruncated {
				return
			}
			next = page.NextContinuationToken
		}
	}
}

// tidy has nothing to do: S3 shows no file that is not whole.
func (s *s3) tidy(context.Context) error { return nil }

// look tries, as somebody without an account, what only this program may do. Only a clear no is one.
func (s *s3) look(ctx context.Context, name string) error {
	var unclear error
	for _, ask := range [][2]string{{http.MethodGet, "/" + name}, {http.MethodGet, "?list-type=2"}, {http.MethodPut, "/" + name}, {http.MethodDelete, "/" + name}} {
		request, err := http.NewRequestWithContext(ctx, ask[0], s.bucket+ask[1], nil)
		if err != nil {
			return &trouble{errStrange, err}
		}
		status := 0
		if answer, err := s.client.Do(request); err == nil {
			status = answer.StatusCode
			_ = answer.Body.Close()
		}
		switch {
		case status >= 200 && status < 300:
			return &trouble{errOpen, nil}
		case status != http.StatusUnauthorized && status != http.StatusForbidden:
			unclear = ErrUnchecked
		}
	}
	return unclear
}

func (s *s3) call(ctx context.Context, method, name string, query url.Values, data []byte) ([]byte, error) {
	address := s.bucket
	if name != "" {
		address += "/" + name
	}
	request, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(data))
	if err != nil {
		return nil, &trouble{errStrange, err}
	}
	request.URL.RawQuery = strings.ReplaceAll(query.Encode(), "+", "%20") // as the signature wants it
	s.sign(request, nameOf(data), time.Now().UTC())
	answer, err := s.client.Do(request)
	if err != nil {
		return nil, &trouble{whyNoAnswer(err), err}
	}
	defer answer.Body.Close()
	body, err := readAll(answer.Body)
	if err != nil {
		return nil, &trouble{errNoAnswer, err}
	}
	if answer.StatusCode >= 200 && answer.StatusCode < 300 {
		if answer.ContentLength < 0 && answer.TransferEncoding == nil { // it may have been cut, and nobody can tell
			return nil, &trouble{errStrange, nil}
		}
		return body, nil
	}
	return nil, refusal(answer.StatusCode, body)
}

func whyNoAnswer(err error) error {
	if errors.Is(err, ErrPlain) {
		return ErrPlain
	}
	if _, ok := errors.AsType[*tls.CertificateVerificationError](err); ok {
		return errCertified
	}
	return errNoAnswer
}

// refusal is what an answer means. Its text is not kept, because S3 repeats the account in it.
func refusal(status int, body []byte) error {
	var said struct{ Code string }
	_ = xml.Unmarshal(body, &said) // without a code the status has to do
	switch said.Code {
	case "NoSuchBucket":
		return &trouble{errNoBucket, nil}
	case "InvalidAccessKeyId", "SignatureDoesNotMatch":
		return &trouble{errLogin, nil}
	case "AccessDenied":
		return &trouble{errRight, nil}
	case "RequestTimeTooSkewed":
		return &trouble{errClock, nil}
	case "AuthorizationHeaderMalformed":
		return &trouble{errRegion, nil}
	}
	switch {
	case said.Code == "NoSuchKey":
		return ErrMissing
	case status == http.StatusInsufficientStorage:
		return &trouble{errFull, nil}
	case status >= 500 || status == http.StatusTooManyRequests:
		return &trouble{errBusy, nil}
	case status >= 300 && status < 400:
		return &trouble{errRegion, nil}
	case status == http.StatusForbidden || status == http.StatusUnauthorized:
		return &trouble{errRight, nil}
	}
	return &trouble{errStrange, nil}
}

// signature puts the signature of a request in its header: AWS Signature Version 4. hash is the SHA-256 of the body.
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
func signature(region, account, secret string) signer {
	return func(r *http.Request, hash string, now time.Time) {
		const signed = "host;x-amz-content-sha256;x-amz-date"
		at, day := now.Format("20060102T150405Z"), now.Format("20060102")
		r.Header.Set("X-Amz-Date", at)
		r.Header.Set("X-Amz-Content-Sha256", hash)
		request := strings.Join([]string{r.Method, cmp.Or(r.URL.EscapedPath(), "/"), r.URL.RawQuery,
			"host:" + r.URL.Host, "x-amz-content-sha256:" + hash, "x-amz-date:" + at, "", signed, hash}, "\n")
		scope := strings.Join([]string{day, region, "s3", "aws4_request"}, "/")
		key := []byte("AWS4" + secret)
		for _, part := range []string{day, region, "s3", "aws4_request", "AWS4-HMAC-SHA256\n" + at + "\n" + scope + "\n" + nameOf([]byte(request))} {
			mac := hmac.New(sha256.New, key)
			_, _ = io.WriteString(mac, part) // never fails
			key = mac.Sum(nil)
		}
		r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+account+"/"+scope+",SignedHeaders="+signed+",Signature="+hex.EncodeToString(key))
	}
}
