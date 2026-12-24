// Package web embeds the built web app in the server.
package web

import (
	"embed"
	"io/fs"
)

// dist/.keep is committed so the server builds before the web app has been built.
//
//go:embed all:dist
var dist embed.FS

func Files() fs.FS {
	f, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // the path is fixed at build time
	}
	return f
}
