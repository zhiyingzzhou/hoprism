package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

type fixtureEntry struct{ name, content string }

func archiveFixture(test *testing.T, entries ...fixtureEntry) []byte {
	test.Helper()
	var payload bytes.Buffer
	writer := zip.NewWriter(&payload)
	for _, entry := range entries {
		file, err := writer.Create(entry.name)
		if err != nil {
			test.Fatal(err)
		}
		if _, err = io.WriteString(file, entry.content); err != nil {
			test.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		test.Fatal(err)
	}
	return payload.Bytes()
}

func TestVergeLibraryArchiveValidation(test *testing.T) {
	index := fixtureEntry{"profiles.yaml", "current: L1\nitems: [{uid: L1, type: local, file: node.yaml, name: Local}]\n"}
	body := fixtureEntry{"profiles/node.yaml", "rules: [\"MATCH,DIRECT\"]\n"}
	for name, entries := range map[string][]fixtureEntry{
		"no index": {body}, "missing profile": {index}, "duplicate index": {index, index, body}, "empty library": {{"profiles.yaml", "items: []"}}, "not a core selection": {{"profiles.yaml", "current: lost\nitems: [{uid: L1, type: local, file: node.yaml}]"}, body}, "invalid member location": {{"profiles.yaml", "items: [{uid: L1, type: local, file: /missing}]"}}, "missing extension": {{"profiles.yaml", "items: [{uid: L1, type: local, file: node.yaml, option: {script: Missing}}]"}, body}, "oversize index": {{"profiles.yaml", string(bytes.Repeat([]byte{' '}, maxVergeIndex+1))}},
	} {
		test.Run(name, func(test *testing.T) {
			if _, err := importVergeLibrary(archiveFixture(test, entries...)); err == nil {
				test.Fatal("unexpected accepted archive")
			}
		})
	}
	archive, err := importVergeLibrary(archiveFixture(test, index, body, fixtureEntry{"verge.yaml", "theme_mode: light"}, fixtureEntry{"config.yaml", "secret: test-only"}))
	if err != nil || len(archive.Profiles) != 1 || len(archive.Settings) != 1 {
		test.Fatal("expected only library and order", err)
	}
}

func TestVergeExportOnlyWritesPortableEntries(test *testing.T) {
	archive := Archive{Format: archiveFormat, State: State{Profile: "L1", Group: "private-chain-state"}, Settings: Preferences{"theme": "dark"}, Profiles: map[string]ProfileInput{"L1": {Name: "Local", Content: "rules: [\"MATCH,DIRECT\"]"}}}
	payload, err := exportVergeLibrary(archive)
	if err != nil {
		test.Fatal(err)
	}
	index, files, err := readVergeIndex(payload)
	if err != nil {
		test.Fatal(err)
	}
	if index.Current != "L1" || len(index.Items) != 8 {
		test.Fatal("incomplete profile index")
	}
	for _, name := range []string{"config.yaml", "verge.yaml", "dns_config.yaml"} {
		if files.files[name] != nil {
			test.Fatalf("unexpected host file %q", name)
		}
	}
	for _, item := range index.Items {
		if _, err := files.read("profiles/" + item.File); err != nil {
			test.Fatal(err)
		}
	}
	got, err := importVergeLibrary(payload)
	if err != nil || got.State.Group != "" || len(got.Profiles) != 1 || got.Profiles["L1"].Content != archive.Profiles["L1"].Content {
		test.Fatal("nonportable state or invalid profile", err)
	}
	if localRules(got.Profiles["L1"], got.Enhancements) == nil || got.Profiles["L1"].Sequences != nil {
		test.Fatal("empty Verge extensions changed local rule editing")
	}
}

// Verge Merge.yaml comment-only/null imports and restores cleanly while sequence/non-map Merge.yaml fails 422.
func TestVergeImportAndRestoreCommentOnlyAndInvalidMerge(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33"})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()

	index := fixtureEntry{"profiles.yaml", "current: L1\nitems:\n  - {uid: L1, type: local, file: node.yaml, name: Local, option: {merge: Merge1}}\n  - {uid: Merge1, type: merge, file: Merge1.yaml, name: Merge1}\n"}
	body := fixtureEntry{"profiles/node.yaml", "rules: [\"MATCH,DIRECT\"]\n"}
	commentOnlyMerge := fixtureEntry{"profiles/Merge1.yaml", "# Generated comment-only Merge.yaml\n# Another comment\n"}

	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}

	okZip := archiveFixture(t, index, body, commentOnlyMerge)
	recImport := httptest.NewRecorder()
	reqImport := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/backups/verge", bytes.NewReader(okZip))
	reqImport.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	router.ServeHTTP(recImport, reqImport)
	if recImport.Code != http.StatusCreated {
		t.Fatalf("expected 201 for comment-only Merge.yaml import, got %d: %s", recImport.Code, recImport.Body.String())
	}
	var backup BackupInfo
	if err := json.Unmarshal(recImport.Body.Bytes(), &backup); err != nil {
		t.Fatal(err)
	}

	recRestore := httptest.NewRecorder()
	reqRestore := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/backups/"+backup.Id+"/restore", nil)
	reqRestore.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	router.ServeHTTP(recRestore, reqRestore)
	if recRestore.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for restoring backup with empty Merge.yaml, got %d: %s", recRestore.Code, recRestore.Body.String())
	}

	badMerge := fixtureEntry{"profiles/Merge1.yaml", "- item1\n- item2\n"}
	badZip := archiveFixture(t, index, body, badMerge)
	recBad := httptest.NewRecorder()
	reqBad := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/backups/verge", bytes.NewReader(badZip))
	reqBad.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	router.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for sequence Merge.yaml, got %d: %s", recBad.Code, recBad.Body.String())
	}
}
