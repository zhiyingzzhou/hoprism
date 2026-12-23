//go:build !embedweb

// Package webui provides optional embedded static web assets for single-binary releases.
package webui

import "net/http"

// EmbeddedFS returns nil unless built with the embedweb build tag.
func EmbeddedFS() http.FileSystem {
	return nil
}
