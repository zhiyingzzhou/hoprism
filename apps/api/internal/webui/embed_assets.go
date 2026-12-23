//go:build embedweb

// Package webui provides optional embedded static web assets for single-binary releases.
package webui

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:dist
var distAssets embed.FS

// EmbeddedFS returns the embedded SPA asset filesystem when dist/index.html is present.
func EmbeddedFS() http.FileSystem {
	sub, err := fs.Sub(distAssets, "dist")
	if err != nil {
		return nil
	}
	info, err := fs.Stat(sub, "index.html")
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	return http.FS(sub)
}
