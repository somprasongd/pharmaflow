// Package lan gives the shop server an HTTPS address that the other counters trust.
// Browsers allow offline pages (service workers) only on HTTPS or localhost.
package lan

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base32"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/pion/mdns/v2"
	"golang.org/x/net/ipv4"
)

// NewHost makes up the address that counters use. It is not an IP number, because the router may hand out another one tomorrow,
// and not the name of the computer, because the shop must keep its address when the server moves to another computer:
// a page at another address would not see the bills that are still waiting in the browser.
func NewHost() string {
	b := make([]byte, 5)
	rand.Read(b)
	return "pharmaflow-" + strings.ToLower(b32.EncodeToString(b)[:6]) + ".local"
}

// Announce answers "who is <host>?" on the local network (mDNS), which Windows asks for every name ending in .local.
// It fails when another computer already answers, so that two servers never share one name.
func Announce(host string) (stop func(), err error) {
	if !strings.HasSuffix(host, ".local") {
		return func() {}, nil // made by the first version: the plain name of the computer, which Windows answers itself
	}
	open := func(names ...string) (*mdns.Conn, error) {
		addr, err := net.ResolveUDPAddr("udp4", mdns.DefaultAddressIPv4)
		if err != nil {
			return nil, err
		}
		l, err := net.ListenUDP("udp4", addr)
		if err != nil {
			return nil, err
		}
		return mdns.Server(ipv4.NewPacketConn(l), nil, &mdns.Config{LocalNames: names, QueryInterval: 300 * time.Millisecond})
	}
	q, err := open()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	_, who, err := q.QueryAddr(ctx, host)
	cancel()
	q.Close()
	if err == nil {
		return nil, fmt.Errorf("มีเซิร์ฟเวอร์อีกเครื่อง (%s) ใช้ชื่อ %s อยู่ในร้าน ปิดเครื่องนั้นก่อน", who, host)
	}
	c, err := open(host)
	if err != nil {
		return nil, err
	}
	return func() { c.Close() }, nil
}

// Identity is what a new computer needs to take the place of this server. It goes into the encrypted backup.
type Identity struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	CA   string `json:"ca"`
	Key  string `json:"key"`
}

func Export(dir string) (ca, key string, err error) {
	a, err := os.ReadFile(filepath.Join(dir, "ca.crt"))
	if err != nil {
		return "", "", err
	}
	b, err := os.ReadFile(filepath.Join(dir, "ca.key"))
	return string(a), string(b), err
}

func Import(dir string, id *Identity) error {
	if _, err := tls.X509KeyPair([]byte(id.CA), []byte(id.Key)); err != nil {
		return err
	}
	return errors.Join(os.MkdirAll(dir, 0o700), os.WriteFile(filepath.Join(dir, "ca.key"), []byte(id.Key), 0o600), os.WriteFile(filepath.Join(dir, "ca.crt"), []byte(id.CA), 0o600))
}

func writePEM(path, kind string, der []byte) error {
	return os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0o600)
}

func load(dir, name string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	p, err := tls.LoadX509KeyPair(filepath.Join(dir, name+".crt"), filepath.Join(dir, name+".key"))
	if err != nil {
		return nil, nil, err
	}
	c, err := x509.ParseCertificate(p.Certificate[0])
	return c, p.PrivateKey.(*ecdsa.PrivateKey), err
}

func issue(dir, name string, t, parent *x509.Certificate, signer *ecdsa.PrivateKey) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	if parent == nil {
		parent, signer = t, key
	}
	t.SerialNumber, _ = rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	t.NotBefore = time.Now().Add(-24 * time.Hour) // counters with a slow clock
	der, err := x509.CreateCertificate(rand.Reader, t, parent, &key.PublicKey, signer)
	if err != nil {
		return nil, nil, err
	}
	kd, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	if err := errors.Join(writePEM(filepath.Join(dir, name+".key"), "EC PRIVATE KEY", kd), writePEM(filepath.Join(dir, name+".crt"), "CERTIFICATE", der)); err != nil {
		return nil, nil, err
	}
	c, err := x509.ParseCertificate(der)
	return c, key, err
}

// Certs returns the shop's own authority and a server certificate for host, making or renewing them when needed.
// The authority can only vouch for this one name, so trusting it does not let anybody imitate other web sites.
func Certs(dir, host string) (*tls.Config, *x509.Certificate, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, nil, err
	}
	names := []string{host}
	if !strings.HasSuffix(host, ".local") {
		names = append(names, host+".local")
	}
	ca, caKey, err := load(dir, "ca")
	if err != nil || ca.VerifyHostname(host) != nil && !permits(ca, host) {
		ca, caKey, err = issue(dir, "ca", &x509.Certificate{Subject: pkix.Name{CommonName: "PharmaFlow " + host}, NotAfter: time.Now().AddDate(10, 0, 0),
			IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign,
			PermittedDNSDomainsCritical: true, PermittedDNSDomains: names, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, nil, nil)
		if err != nil {
			return nil, nil, err
		}
	}
	c, key, err := load(dir, "server")
	if err != nil || c.CheckSignatureFrom(ca) != nil || c.VerifyHostname(host) != nil || time.Until(c.NotAfter) < 60*24*time.Hour {
		c, key, err = issue(dir, "server", &x509.Certificate{Subject: pkix.Name{CommonName: host}, NotAfter: time.Now().AddDate(1, 0, 0), DNSNames: names,
			KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, ca, caKey)
		if err != nil {
			return nil, nil, err
		}
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{{Certificate: [][]byte{c.Raw, ca.Raw}, PrivateKey: key}}}, ca, nil
}

func permits(ca *x509.Certificate, host string) bool {
	for _, d := range ca.PermittedDNSDomains {
		if d == host {
			return true
		}
	}
	return false
}

// A join code is typed or copied from the server's own screen to the new counter. It carries a fingerprint, so the counter
// knows that it talks to the right server before it trusts anything, and a short-lived secret, so only invited machines get in.
const fpLen, secretLen = 10, 5

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func NewSecret() string {
	b := make([]byte, secretLen)
	rand.Read(b)
	return b32.EncodeToString(b)
}

func Code(ca *x509.Certificate, secret string) string {
	h := sha256.Sum256(ca.Raw)
	s := b32.EncodeToString(h[:fpLen]) + secret
	var g []string
	for ; len(s) > 0; s = s[4:] {
		g = append(g, s[:4])
	}
	return strings.Join(g, "-")
}

// Join fetches the authority from server ("name:port"), checks it against the code, and then checks that the server really uses it.
func Join(server, code string) (caDER []byte, secret string, err error) {
	code = strings.NewReplacer("-", "", " ", "", "0", "O", "1", "I").Replace(strings.ToUpper(code))
	fp := base32.StdEncoding.EncodedLen(fpLen)
	if len(code) != fp+base32.StdEncoding.EncodedLen(secretLen) {
		return nil, "", errors.New("รหัสเพิ่มเครื่องไม่ครบ")
	}
	get := func(t *tls.Config, path string) ([]byte, error) {
		c := http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: t}}
		r, err := c.Get("https://" + server + path)
		if err != nil {
			return nil, err
		}
		defer r.Body.Close()
		if r.StatusCode != 200 {
			return nil, fmt.Errorf("%s: %s", path, r.Status)
		}
		return io.ReadAll(io.LimitReader(r.Body, 64<<10))
	}
	caDER, err = get(&tls.Config{InsecureSkipVerify: true}, "/ca.crt") // nothing is trusted yet: the fingerprint decides
	if err != nil {
		return nil, "", fmt.Errorf("ติดต่อเซิร์ฟเวอร์ %s ไม่ได้: %w", server, err)
	}
	h := sha256.Sum256(caDER)
	if b32.EncodeToString(h[:fpLen]) != code[:fp] {
		return nil, "", errors.New("รหัสไม่ตรงกับเซิร์ฟเวอร์นี้ ตรวจชื่อเครื่องและรหัสอีกครั้ง")
	}
	ca, err := x509.ParseCertificate(caDER)
	if err != nil {
		return nil, "", err
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	if _, err := get(&tls.Config{RootCAs: pool}, "/ca.crt"); err != nil {
		return nil, "", err
	}
	return caDER, code[fp:], nil
}
