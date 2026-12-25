// Command devdb prepares the database of make dev and prints its address for each account.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const name = "pharmaflow_dev"

func main() {
	log.SetFlags(0)
	if err := run(os.Getenv("PF_DEV_DATABASE_URL")); err != nil {
		log.Fatal(err)
	}
}

func run(address string) error {
	at, err := parse(address)
	if err != nil {
		return err
	}
	ctx := context.Background()
	err = dbtest.Create(ctx, address, name)
	if pg, ok := errors.AsType[*pgconn.PgError](err); err != nil && (!ok || pg.Code != "42P04") { // it exists already
		return err
	}
	for _, account := range []string{"pharmaflow_app", "pharmaflow_owner"} {
		conn, err := pgx.Connect(ctx, addressOf(at, account))
		if err != nil {
			return fmt.Errorf("เข้าด้วยบัญชี %s ไม่ได้ ถ้าบัญชีนี้มีอยู่ก่อนและใช้รหัสอื่น ให้ใช้ PostgreSQL อีกชุดสำหรับพัฒนา: %w", account, err)
		}
		if err := conn.Close(ctx); err != nil {
			return err
		}
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]string{
		"app": addressOf(at, "pharmaflow_app"), "owner": addressOf(at, "pharmaflow_owner"),
	})
}

func parse(address string) (*url.URL, error) {
	at, err := url.Parse(address)
	if err != nil || at.Scheme != "postgres" && at.Scheme != "postgresql" || at.Host == "" && at.Query().Get("host") == "" {
		return nil, errors.New("PF_DEV_DATABASE_URL ต้องเป็นรูปแบบ postgres://บัญชี:รหัส@เครื่อง:พอร์ต/ฐาน") // the cause may hold the password
	}
	return at, nil
}

// addressOf is the same server with another account and the database of make dev. The program takes all of these
// only before the ?, so host and port go there too.
func addressOf(at *url.URL, account string) string {
	more := at.Query()
	servers := inFront(at.Host, more)
	for _, key := range []string{"user", "password", "passfile", "dbname", "database", "host", "port"} { // these win over the rest of the address
		more.Del(key)
	}
	return "postgres://" + account + ":dev@" + servers + "/" + name + "?" + more.Encode()
}

// inFront is every host with its port. As options they win over the servers that stand before the ?. A socket is
// a folder, whose / would end the host. The package url cannot write that.
func inFront(servers string, more url.Values) string {
	var hosts, ports []string
	for server := range strings.SplitSeq(servers, ",") {
		end := strings.LastIndex(server, ":")
		if end < strings.LastIndex(server, "]") || end < 0 { // the last : is of a number of IPv6, or there is none
			end = len(server)
		}
		hosts, ports = append(hosts, strings.Trim(server[:end], "[]")), append(ports, strings.TrimPrefix(server[end:], ":"))
	}
	if all := more["host"]; len(all) > 0 { // the last one counts
		hosts = strings.Split(all[len(all)-1], ",")
	}
	if all := more["port"]; len(all) > 0 {
		ports = strings.Split(all[len(all)-1], ",")
	}
	for i, host := range hosts {
		hosts[i] = url.PathEscape(host)
		if strings.Contains(host, ":") {
			hosts[i] = "[" + hosts[i] + "]"
		}
		port := ports[min(i, len(ports)-1)] // one port is for every host. Any other number of them did not get here
		if port != "" {
			hosts[i] += ":" + port
		}
	}
	return strings.Join(hosts, ",")
}
