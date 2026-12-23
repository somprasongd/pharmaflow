// Package cfg holds the settings the installer writes and the programs read.
package cfg

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
)

// Server is stored in <data>/server/config.json, readable only by the service account and admins.
type Server struct {
	Engine          string `json:"engine"`                // "sqlite" (default in a shop) or "postgres"
	DBName          string `json:"dbName"`                // SQLite file name without extension, or PostgreSQL database name
	DatabaseURL     string `json:"databaseUrl,omitempty"` // VPS: an existing PostgreSQL that we do not start or stop
	Listen          string `json:"listen,omitempty"`      // VPS: "0.0.0.0:8480" inside the container
	PublicOrigin    string `json:"publicOrigin,omitempty"`
	Port            int    `json:"port"`
	LanPort         int    `json:"lanPort,omitempty"` // HTTPS for the other counters in the shop; 0 = this computer only
	LanHost         string `json:"lanHost,omitempty"` // the name in their address; stays the same if the computer is renamed
	PgData          string `json:"pgData,omitempty"`  // folder of the PostgreSQL data; changes with a major version
	PgPort          int    `json:"pgPort"`
	PgSuperPassword string `json:"pgSuperPassword"`
	PgAppPassword   string `json:"pgAppPassword"`
	BackupDir       string `json:"backupDir"`
	BackupRecipient string `json:"backupRecipient"` // age public key; the private key never stays on this machine
	BackupEveryMin  int    `json:"backupEveryMin"`
	HelperPort      int    `json:"helperPort"`
	HelperToken     string `json:"helperToken"`
}

// Helper is stored in <data>/helper/helper.json, readable by the Windows user at the counter.
type Helper struct {
	Port           int      `json:"port"`
	Token          string   `json:"token"`
	AllowedOrigins []string `json:"allowedOrigins"`
	LabelPrinter   string   `json:"labelPrinter"`
	DrawerTarget   string   `json:"drawerTarget"` // "win:<printer name>" or "tcp:<host>:<port>"
	DrawerPin      int      `json:"drawerPin"`    // 0 = pin 2, 1 = pin 5
	BackupFrom     string   `json:"backupFrom"`   // folder the server writes to
	OffsiteDir     string   `json:"offsiteDir"`   // for example a Google Drive folder of this Windows user
	PrintToDir     string   `json:"printToDir,omitempty"`
}

func Load[T any](path string) (*T, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	v := new(T)
	if err := json.Unmarshal(b, v); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return v, nil
}

// Save writes through a temporary file so that a power cut cannot leave half a config behind.
func Save(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func Secret() string {
	b := make([]byte, 24)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// FreePort returns want when it is free on loopback, otherwise the next free port above it.
func FreePort(want int) int {
	for p := want; p < want+200; p++ {
		l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			l.Close()
			return p
		}
	}
	return want
}

// StartError is the file in the server folder that tells setup why the server did not start.
const StartError = "start-error.txt"
