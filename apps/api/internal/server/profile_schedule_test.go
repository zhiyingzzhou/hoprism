package server

import (
	"reflect"
	"testing"
	"time"
)

func TestLegacyProfileSchedules(t *testing.T) {
	const updated = "2026-06-01T10:00:00Z"
	for _, entry := range []struct {
		json string
		want string
	}{
		{`{"remote":true,"interval":15,"updated":"` + updated + `"}`, "2026-06-01T10:15:00Z"},
		{`{"remote":true,"interval":15,"updated":"` + updated + `","nextUpdate":"2026-06-01T11:15:00Z"}`, "2026-06-01T11:15:00Z"},
		{`{"remote":false,"interval":15,"updated":"` + updated + `"}`, ""},
		{`{"remote":true,"autoUpdate":false,"interval":15,"updated":"` + updated + `"}`, ""},
		{`{"remote":true,"interval":0,"updated":"` + updated + `"}`, ""},
	} {
		profile, err := profileSummary([]byte(entry.json))
		if err != nil {
			t.Fatal(err)
		}
		if entry.want == "" {
			if profile.NextUpdate != nil {
				t.Fatalf("unexpected schedule %s", profile.NextUpdate)
			}
			continue
		}
		expected, _ := time.Parse(time.RFC3339, entry.want)
		if profile.NextUpdate == nil || !expected.Equal(*profile.NextUpdate) || profileDue(profile, expected.Add(-time.Second)) || !profileDue(profile, expected) {
			t.Fatalf("expected boundary %s; got %v", entry.want, profile.NextUpdate)
		}
	}
}

func TestGlobalEnhancementsPreserveFeedMetadataAndRetry(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	input := ProfileInput{Name: "Feed", Url: "https://feed.invalid/config", Interval: 15, Content: `rules: ["MATCH,DIRECT"]`}
	if _, err := dashboard.saveProfile(test.Context(), "feed", input, false, "configured"); err != nil {
		test.Fatal(err)
	}
	const previous = `{"usage":{"total":600},"home":"https://feed.invalid/help","status":"refresh-error","nextUpdate":"2026-06-01T12:30:00Z"}`
	if _, err := dashboard.db.Exec(`UPDATE profiles SET summary=json_patch(summary,?) WHERE id='feed'`, previous); err != nil {
		test.Fatal(err)
	}
	profiles, err := dashboard.profiles()
	if err != nil || len(profiles) != 1 {
		test.Fatal("missing profile before applying enhancements", err)
	}
	expected := profiles[0]
	expected.Nodes, expected.Groups = []string{"New"}, []string{"Group"}
	archive, err := dashboard.archive()
	if err != nil {
		test.Fatal(err)
	}
	archive.Enhancements.Merge = "proxies: [{name: New, type: direct}]\nproxy-groups: [{name: Group, type: select, proxies: [New]}]"
	if err := dashboard.stageArchive(test.Context(), archive, true); err != nil {
		test.Fatal(err)
	}
	profiles, err = dashboard.profiles()
	if err != nil || len(profiles) != 1 || !reflect.DeepEqual(profiles[0], expected) {
		test.Fatalf("global enhancements changed subscription metadata or missed compiled nodes/groups: %+v, %v", profiles, err)
	}
}
