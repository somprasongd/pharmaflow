// Package api holds the contract between the web app and the server.
package api

import _ "embed"

// Spec is openapi.yaml. The server reads from it which right each operation needs.
//
//go:embed openapi.yaml
var Spec []byte
