//go:build windows

// PharmaFlowSetup.exe: double-click, answer the Windows prompt, and the shop page opens.
package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"filippo.io/age"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/cfg"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/pg"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

//go:embed payload.zip
var payload []byte

const (
	svcName = "PharmaFlow"
	// Runs as LocalService, which may always start services. A virtual account (NT SERVICE\PharmaFlow) needs the
	// "log on as a service" right for ALL SERVICES, and that is missing on some machines (Windows Sandbox for one).
	// The service's own SID is still in its token, so folder rights are given to that SID and not to LocalService.
	svcAccount = `NT AUTHORITY\LocalService`
	svcSID     = `NT SERVICE\` + svcName
	runKey     = `Software\Microsoft\Windows\CurrentVersion\Run`
)

var (
	dir       = flag.String("dir", filepath.Join(os.Getenv("ProgramFiles"), "PharmaFlow"), "program folder")
	data      = flag.String("data", filepath.Join(os.Getenv("ProgramData"), "PharmaFlow"), "data folder")
	engine    = flag.String("engine", "postgres", "postgres, or sqlite (experiment)")
	port      = flag.Int("port", 8480, "")
	keyOut    = flag.String("key-out", "", "where to write the recovery key (default: Desktop)")
	noService = flag.Bool("no-service", false, "testing: run as normal processes, no administrator needed")
	silent    = flag.Bool("silent", false, "no windows, no browser")
	uninstall = flag.Bool("uninstall", false, "remove the program and keep the data")
	result    = flag.String("result", "", "write a JSON report here")
	lanPort   = flag.Int("lan", 0, "server: let other counters connect with HTTPS on this port, normally 8443")
	join      = flag.String("join", "", "second counter: name:port of the shop server")
	code      = flag.String("code", "", "second counter: the code shown by the server")
	patience  = flag.Duration("wait", 10*time.Minute, "how long to wait for the server; a major version of PostgreSQL copies all data")
	child     = flag.Bool("elevated-child", false, "internal")
)

func main() {
	flag.Parse()
	if *keyOut == "" {
		if d, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0); err == nil {
			*keyOut = filepath.Join(d, "PharmaFlow-กุญแจกู้คืน.txt")
		}
	}
	err := run()
	if *result != "" && !*child {
		r := map[string]any{"ok": err == nil, "dir": *dir, "data": *data}
		if err != nil {
			r["error"] = err.Error()
		}
		b, _ := json.Marshal(r)
		os.WriteFile(*result, b, 0o644)
	}
	if err != nil {
		if *child {
			os.WriteFile(childErr(), []byte(err.Error()), 0o644)
		} else {
			box("ติดตั้งไม่สำเร็จ\n\n"+err.Error(), 0x10)
		}
		os.Exit(1)
	}
}

func childErr() string { return *keyOut + ".error" }

func box(text string, icon uintptr) {
	fmt.Println(text)
	if *silent {
		return
	}
	t, _ := windows.UTF16PtrFromString(text)
	c, _ := windows.UTF16PtrFromString("PharmaFlow")
	windows.NewLazySystemDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), icon)
}

func run() error {
	machinePart := install
	if *join != "" {
		machinePart = installCounter
	}
	if *uninstall {
		machinePart = remove
		stopHelper()
	}
	switch {
	case *noService, *child, windows.GetCurrentProcessToken().IsElevated():
		if err := machinePart(); err != nil {
			return err
		}
	default:
		if err := elevate(); err != nil {
			return err
		}
	}
	if *child {
		return nil
	}
	if *uninstall {
		box("ถอนโปรแกรมแล้ว ข้อมูลร้านยังอยู่ที่\n"+*data, 0x40)
		return nil
	}
	// From here on we are the normal Windows user again: the helper must run in this session to see its printers.
	h, err := cfg.Load[cfg.Helper](filepath.Join(*data, "helper", "helper.json"))
	if err != nil {
		return err
	}
	if *join == "" {
		if err := waitReady(h.AllowedOrigins[0], *patience); err != nil {
			return err
		}
	}
	exe := filepath.Join(*dir, "pharmaflow.exe")
	if !*noService {
		k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
		if err != nil {
			return err
		}
		defer k.Close()
		if err := k.SetStringValue("PharmaFlowHelper", fmt.Sprintf(`"%s" helper --data "%s"`, exe, *data)); err != nil {
			return err
		}
	}
	stopHelper()
	if err := start(exe, "helper", "--data", *data); err != nil {
		return err
	}
	url := h.AllowedOrigins[0] + "/"
	first := url // what to open now
	if *join != "" {
		first = joinedURL(url, h)
		if *result != "" {
			os.WriteFile(*result+".url", []byte(first), 0o600)
		}
	}
	if !*silent {
		if d, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0); err == nil {
			os.WriteFile(filepath.Join(d, "PharmaFlow.url"), []byte("[InternetShortcut]\r\nURL="+url+"\r\n"), 0o644)
		}
		if *join == "" {
			box("ติดตั้งเสร็จแล้ว\n\nกุญแจกู้คืนอยู่ในไฟล์\n"+*keyOut+"\nพิมพ์เก็บไว้นอกร้าน แล้วลบไฟล์นี้ ถ้าไม่มีกุญแจจะเปิดไฟล์สำรองไม่ได้", 0x40)
		}
		exec.Command("rundll32", "url.dll,FileProtocolHandler", first).Start()
	}
	return nil
}

// elevate runs ourselves again as administrator and waits.
func elevate() error {
	self, _ := os.Executable()
	args := []string{"--elevated-child", "--key-out", *keyOut} // the desktop of the person installing, not of the administrator
	for _, a := range os.Args[1:] {
		args = append(args, a)
	}
	for i := range args {
		args[i] = syscall.EscapeArg(args[i])
	}
	type info struct {
		size                       uint32
		mask                       uint32
		hwnd                       uintptr
		verb, file, params, folder *uint16
		show                       int32
		inst, idl                  uintptr
		class                      *uint16
		key                        uintptr
		hot                        uint32
		icon, process              uintptr
	}
	u := func(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
	i := info{mask: 0x40, verb: u("runas"), file: u(self), params: u(strings.Join(args, " "))}
	i.size = uint32(unsafe.Sizeof(i))
	if r, _, err := windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW").Call(uintptr(unsafe.Pointer(&i))); r == 0 {
		return fmt.Errorf("ต้องกด \"ใช่\" ในหน้าต่างขอสิทธิ์ของ Windows: %w", err)
	}
	h := windows.Handle(i.process)
	defer windows.CloseHandle(h)
	windows.WaitForSingleObject(h, windows.INFINITE)
	var code uint32
	windows.GetExitCodeProcess(h, &code)
	if code != 0 {
		b, _ := os.ReadFile(childErr())
		os.Remove(childErr())
		return fmt.Errorf("%s (code %d)", b, code)
	}
	return nil
}

func install() error {
	if v := windows.RtlGetVersion(); v.MajorVersion < 10 {
		return errors.New("ต้องใช้ Windows 10 ขึ้นไป")
	}
	if !pg.ASCII(*dir) || !pg.ASCII(*data) { // checked for SQLite too, because the shop may switch later
		return errors.New("ต้องติดตั้งในโฟลเดอร์ชื่ออังกฤษ")
	}
	var free uint64
	root, _ := windows.UTF16PtrFromString(filepath.VolumeName(*data) + `\`)
	if err := windows.GetDiskFreeSpaceEx(root, &free, nil, nil); err == nil && free < 2<<30 {
		return errors.New("พื้นที่ว่างไม่ถึง 2 GB")
	}
	server := filepath.Join(*data, "server")
	confPath := filepath.Join(server, "config.json")
	stopService()
	stopHelper()
	if _, err := os.Stat(confPath); err == nil {
		stopServer(server)
		return update(server)
	}
	if err := extract(); err != nil {
		return err
	}
	if _, err := os.Stat(confPath); err != nil { // first install; an upgrade keeps config and data
		key, err := age.GenerateX25519Identity()
		if err != nil {
			return err
		}
		c := cfg.Server{Engine: *engine, Port: cfg.FreePort(*port), PgPort: cfg.FreePort(55432), PgSuperPassword: cfg.Secret(), PgAppPassword: cfg.Secret(),
			BackupDir: filepath.Join(*data, "backup"), BackupRecipient: key.Recipient().String(), BackupEveryMin: 60, HelperToken: cfg.Secret()}
		c.HelperPort = cfg.FreePort(c.Port + 1)
		h := cfg.Helper{Port: c.HelperPort, Token: c.HelperToken, BackupFrom: c.BackupDir,
			AllowedOrigins: []string{fmt.Sprintf("http://localhost:%d", c.Port), fmt.Sprintf("http://127.0.0.1:%d", c.Port)}}
		text := "กุญแจกู้คืน PharmaFlow\r\nพิมพ์เก็บไว้นอกร้าน ใครมีกุญแจนี้กับไฟล์สำรองจะเปิดข้อมูลร้านได้\r\n\r\n" + key.String() + "\r\n"
		if err := os.WriteFile(*keyOut, append([]byte("\ufeff"), text...), 0o600); err != nil {
			return err
		}
		if err := errors.Join(cfg.Save(filepath.Join(*data, "helper", "helper.json"), h), os.MkdirAll(c.BackupDir, 0o755), cfg.Save(confPath, c)); err != nil {
			return err
		}
	}
	return startServer(server)
}

// startServer opens the shop to the network when asked, and starts the service.
func startServer(server string) error {
	confPath := filepath.Join(server, "config.json")
	if *lanPort != 0 {
		c, err := cfg.Load[cfg.Server](confPath)
		if err != nil {
			return err
		}
		c.LanPort = *lanPort
		if err := cfg.Save(confPath, c); err != nil {
			return err
		}
		if !*noService {
			if err := openFirewall(*lanPort); err != nil {
				return err
			}
		}
	}
	if *noService {
		return start(filepath.Join(*dir, "pharmaflow.exe"), "serve", "--data", *data)
	}
	return service(server)
}

func service(server string) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	s, err := m.OpenService(svcName)
	if err != nil {
		s, err = m.CreateService(svcName, filepath.Join(*dir, "pharmaflow.exe"), mgr.Config{
			DisplayName: "PharmaFlow", Description: "เซิร์ฟเวอร์ของร้าน", StartType: mgr.StartAutomatic, ServiceStartName: svcAccount, SidType: windows.SERVICE_SID_TYPE_UNRESTRICTED,
		}, "serve", "--data", *data)
		if err != nil {
			return err
		}
		if err := s.SetRecoveryActions([]mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 5 * time.Second}, {Type: mgr.ServiceRestart, Delay: 30 * time.Second}, {Type: mgr.ServiceRestart, Delay: time.Minute}}, 86400); err != nil {
			return err
		}
		s.SetRecoveryActionsOnNonCrashFailures(true)
	}
	defer s.Close()
	// Passwords and patient data: only the service, SYSTEM and administrators. SIDs work on every Windows language.
	for _, a := range [][]string{
		{server, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", svcSID + ":(OI)(CI)F"},
		{filepath.Join(*data, "backup"), "/grant:r", svcSID + ":(OI)(CI)M"},
		{filepath.Join(*data, "helper"), "/grant:r", "*S-1-5-32-545:(OI)(CI)M"},
	} {
		if err := icacls(a...); err != nil {
			return err
		}
	}
	return s.Start()
}

func stopService() {
	m, err := mgr.Connect()
	if err != nil {
		return
	}
	defer m.Disconnect()
	s, err := m.OpenService(svcName)
	if err != nil {
		return
	}
	defer s.Close()
	s.Control(svc.Stop)
	for range 60 {
		if q, err := s.Query(); err != nil || q.State == svc.Stopped {
			return
		}
		time.Sleep(time.Second)
	}
}

func remove() error {
	stopService()
	netsh("delete", "rule", "name="+svcName)
	forgetServer()
	if m, err := mgr.Connect(); err == nil {
		if s, err := m.OpenService(svcName); err == nil {
			s.Delete()
			s.Close()
		}
		m.Disconnect()
	}
	if _, err := os.Stat(filepath.Join(*dir, "pharmaflow.exe")); err != nil {
		return nil // not ours, or already gone
	}
	return errors.Join(os.Remove(filepath.Join(*dir, "pharmaflow.exe")), os.RemoveAll(filepath.Join(*dir, "pgsql")), removeOld())
}

// stopHelper ends only the helper that was started from our own program folder.
func stopHelper() {
	if k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE); err == nil && *uninstall && !*noService {
		k.DeleteValue("PharmaFlowHelper")
		k.Close()
	}
	stopPID(filepath.Join(*data, "helper", "helper.pid"))
}

// stopPID ends the process in the file, if it is still our program.
func stopPID(file string) {
	b, err := os.ReadFile(file)
	if err != nil {
		return
	}
	var pid int
	fmt.Sscan(string(b), &pid)
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, 1024)
	n := uint32(len(buf))
	if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) == nil && strings.EqualFold(windows.UTF16ToString(buf[:n]), filepath.Join(*dir, "pharmaflow.exe")) {
		windows.TerminateProcess(h, 0)
		windows.WaitForSingleObject(h, 5000)
	}
}

// extract writes the program files, or only the named ones.
func extract(only ...string) error {
	z, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		return err
	}
	for _, f := range z.File {
		if len(only) > 0 && !slices.Contains(only, f.Name) {
			continue
		}
		p := filepath.Join(*dir, filepath.FromSlash(f.Name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		r, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.Create(p)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, r)
		r.Close()
		if err := errors.Join(err, w.Close()); err != nil {
			return err
		}
	}
	return nil
}

// start runs a program that keeps going after setup ends.
func start(exe string, args ...string) error {
	c := exec.Command(exe, args...)
	c.Dir = filepath.Dir(exe)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000 | windows.CREATE_NEW_PROCESS_GROUP}
	return c.Start()
}

// waitReady reads the port from the helper config, because the server config is closed to normal users.
func waitReady(origin string, wait time.Duration) error {
	origin = strings.Replace(origin, "localhost", "127.0.0.1", 1)
	for t := time.Now(); time.Since(t) < wait; time.Sleep(300 * time.Millisecond) {
		r, err := http.Get(origin + "/api/health")
		if err == nil {
			r.Body.Close()
			if r.StatusCode == 200 {
				return nil
			}
		}
		if b, err := os.ReadFile(filepath.Join(*data, "server", cfg.StartError)); err == nil && len(b) > 0 {
			return errors.New(string(b))
		}
	}
	return errors.New("โปรแกรมไม่เริ่มทำงานในเวลาที่กำหนด ดูบันทึกที่ " + filepath.Join(*data, "server", "logs"))
}
