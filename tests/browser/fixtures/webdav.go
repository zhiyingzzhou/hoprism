package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"

	"golang.org/x/net/webdav"
)

func main() {
	password := os.Getenv("HOPRISM_TEST_DAV_PASSWORD")
	if password == "" {
		os.Exit(1)
	}
	directory := &webdav.Handler{Prefix: "/vault/", FileSystem: webdav.NewMemFS(), LockSystem: webdav.NewMemLS()}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		name, supplied, authorized := request.BasicAuth()
		if !authorized || name != "fixture" || supplied != password {
			writer.WriteHeader(http.StatusUnauthorized)
			return
		}
		directory.ServeHTTP(writer, request)
	}))
	defer server.Close()
	fmt.Println(server.URL + "/vault/")
	_, _ = io.Copy(io.Discard, os.Stdin)
}
