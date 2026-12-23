//go:build windows

package main

import (
	"crypto/sha1"
	"crypto/x509"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"

	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/lan"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// installCounter prepares a second counter: only the print helper, and trust in the shop server's certificate.
func installCounter() error {
	der, secret, err := lan.Join(*join, *code)
	if err != nil {
		return err
	}
	stopHelper()
	if err := extract("pharmaflow.exe"); err != nil {
		return err
	}
	forgetServer() // run again for another server
	if err := trust(der); err != nil {
		return err
	}
	if err := allowHelper("https://" + *join); err != nil {
		return err
	}
	p := filepath.Join(*data, "helper", "helper.json")
	h, err := cfg.Load[cfg.Helper](p)
	if err != nil {
		h = &cfg.Helper{Port: cfg.FreePort(8481), Token: cfg.Secret()}
	}
	h.AllowedOrigins = []string{"https://" + *join}
	if err := errors.Join(cfg.Save(p, h), os.WriteFile(secretFile(), []byte(secret), 0o600), os.WriteFile(caFile(), der, 0o644)); err != nil {
		return err
	}
	if *noService {
		return nil
	}
	return icacls(filepath.Join(*data, "helper"), "/grant:r", "*S-1-5-32-545:(OI)(CI)M")
}

func caFile() string     { return filepath.Join(*data, "helper", "server-ca.crt") }
func secretFile() string { return filepath.Join(*data, "helper", "join") }

func joinedURL(url string, h *cfg.Helper) string {
	s, _ := os.ReadFile(secretFile())
	os.Remove(secretFile())
	return fmt.Sprintf("%s#join=%d.%s.%s", url, h.Port, h.Token, s)
}

// trust adds the shop's own authority for all users of this computer. It is limited to the server's name.
// Without administrator rights (testing) nothing is added.
func trust(der []byte) error {
	if *noService {
		return nil
	}
	if c, err := x509.ParseCertificate(der); err != nil || !c.PermittedDNSDomainsCritical {
		return errors.New("ใบรับรองของเซิร์ฟเวอร์ไม่ถูกต้อง")
	}
	name, _ := windows.UTF16PtrFromString("ROOT")
	st, err := windows.CertOpenStore(windows.CERT_STORE_PROV_SYSTEM, 0, 0, windows.CERT_SYSTEM_STORE_LOCAL_MACHINE, uintptr(unsafe.Pointer(name)))
	if err != nil {
		return err
	}
	defer windows.CertCloseStore(st, 0)
	c, err := windows.CertCreateCertificateContext(windows.X509_ASN_ENCODING, &der[0], uint32(len(der)))
	if err != nil {
		return err
	}
	defer windows.CertFreeCertificateContext(c)
	return windows.CertAddCertificateContextToStore(st, c, windows.CERT_STORE_ADD_REPLACE_EXISTING, nil)
}

// Browsers ask the user before a page from the network may talk to a program on the same computer (Local Network Access).
// The shop's own page is allowed here in advance, or label printing would depend on somebody pressing the right button.
// Chrome and Edge up to 145 use the first name, later versions the second.
var policies = []string{"LocalNetworkAccessAllowedForUrls", "LoopbackNetworkAllowedForUrls"}

func eachPolicy(do func(path string) error) (err error) {
	for _, browser := range []string{`Google\Chrome`, `Microsoft\Edge`} {
		for _, p := range policies {
			err = errors.Join(err, do(`SOFTWARE\Policies\`+browser+`\`+p))
		}
	}
	return err
}

func allowHelper(origin string) error {
	if *noService {
		return nil
	}
	return eachPolicy(func(path string) error {
		k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, path, registry.SET_VALUE|registry.QUERY_VALUE)
		if err != nil {
			return err
		}
		defer k.Close()
		for i := 1; ; i++ { // keep entries that somebody else made
			v, _, err := k.GetStringValue(fmt.Sprint(i))
			if err == registry.ErrNotExist || v == origin {
				return k.SetStringValue(fmt.Sprint(i), origin)
			}
		}
	})
}

// forgetServer takes back what installCounter changed in Windows.
func forgetServer() {
	h, err := cfg.Load[cfg.Helper](filepath.Join(*data, "helper", "helper.json"))
	der, err2 := os.ReadFile(caFile())
	if *noService || err != nil || err2 != nil || len(h.AllowedOrigins) == 0 {
		return
	}
	quiet("certutil", "-delstore", "Root", fmt.Sprintf("%x", sha1.Sum(der)))
	eachPolicy(func(path string) error {
		k, err := registry.OpenKey(registry.LOCAL_MACHINE, path, registry.SET_VALUE|registry.QUERY_VALUE)
		if err != nil {
			return nil
		}
		defer k.Close()
		names, _ := k.ReadValueNames(0)
		for _, n := range names {
			if v, _, err := k.GetStringValue(n); err == nil && v == h.AllowedOrigins[0] {
				k.DeleteValue(n)
			}
		}
		return nil
	})
}

// openFirewall lets machines of the same network reach the HTTPS port. Every profile, because Windows calls
// most new networks "public", and only the local subnet, because the port must not be reachable from further away.
func openFirewall(port int) error {
	netsh("delete", "rule", "name="+svcName)
	// Other counters ask for the shop's name on this port (mDNS).
	if err := netsh("add", "rule", "name="+svcName, "dir=in", "action=allow", "protocol=UDP", "localport=5353",
		"program="+filepath.Join(*dir, "pharmaflow.exe"), "profile=any", "remoteip=localsubnet"); err != nil {
		return err
	}
	return netsh("add", "rule", "name="+svcName, "dir=in", "action=allow", "protocol=TCP", fmt.Sprint("localport=", port),
		"program="+filepath.Join(*dir, "pharmaflow.exe"), "profile=any", "remoteip=localsubnet")
}

func netsh(args ...string) error {
	return quiet("netsh", append([]string{"advfirewall", "firewall"}, args...)...)
}
func icacls(args ...string) error { return quiet("icacls", args...) }

var hidden = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}

func quiet(name string, args ...string) error {
	c := exec.Command(name, args...)
	c.SysProcAttr = hidden
	if out, err := c.CombinedOutput(); err != nil {
		return fmt.Errorf("%s %v: %w: %s", name, args, err, out)
	}
	return nil
}
