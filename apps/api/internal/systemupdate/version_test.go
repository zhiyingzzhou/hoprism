package systemupdate

import "testing"

func TestParseVersionAndComparison(t *testing.T) {
	v, p, ok := ParseVersion("v1.2.3")
	if !ok || v != "v1.2.3" || p.Major != 1 || p.Minor != 2 || p.Patch != 3 || p.Prerelease != "" {
		t.Fatalf("unexpected ParseVersion(v1.2.3): %q %+v %v", v, p, ok)
	}
	v, p, ok = ParseVersion("2.0.0-rc.4")
	if !ok || v != "v2.0.0-rc.4" || p.RC != 4 || p.Prerelease != "rc.4" {
		t.Fatalf("unexpected ParseVersion(2.0.0-rc.4): %q %+v %v", v, p, ok)
	}
	for _, invalid := range []string{"", "dev", "v1.2", "v1.2.3-", "v1.2.3-rc.0", "v1.2.a"} {
		if _, _, ok := ParseVersion(invalid); ok {
			t.Fatalf("expected ParseVersion(%q) to fail", invalid)
		}
	}

	if !IsNewer("v0.1.0", "v0.2.0") {
		t.Fatal("expected v0.2.0 > v0.1.0")
	}
	if IsNewer("v0.2.0", "v0.3.0-rc.1") {
		t.Fatal("stable channel must ignore prerelease")
	}
	if IsNewer("v0.2.0", "v0.2.0") || IsNewer("v0.2.0", "v0.1.9") {
		t.Fatal("expected equal or older version not to be newer")
	}
	if !IsNewerRC("v0.2.0-rc.1", "v0.2.0-rc.2") {
		t.Fatal("rc channel should accept newer rc")
	}
	if IsNewerRC("v1.0.0-rc.1", "v1.0.0-rc.1") {
		t.Fatal("equal rc version must not be reported as newer")
	}
	_, rc1, _ := ParseVersion("v1.0.0-rc.1")
	_, rc1b, _ := ParseVersion("v1.0.0-rc.1")
	if got := Compare(rc1, rc1b); got != 0 {
		t.Fatalf("Compare equal rc versions = %d, want 0", got)
	}
	if !IsNewerRC("v0.2.0-rc.2", "v0.2.0") {
		t.Fatal("rc channel should accept stable graduation")
	}
	if CurrentChannel("v0.2.0-rc.1") != ChannelRC {
		t.Fatal("expected rc channel")
	}
	if CurrentChannel("v0.2.0") != ChannelStable {
		t.Fatal("expected stable channel")
	}
}

func TestArchiveAndBackupNames(t *testing.T) {
	if got := ArchiveName("v0.3.1", "linux", "arm64"); got != "hoprism_0.3.1_linux_arm64.tar.gz" {
		t.Fatalf("ArchiveName = %q", got)
	}
	if got := SafeBackupVersion("v0.3.1-rc.1/../evil"); got != "v0.3.1-rc.1_.._evil" {
		t.Fatalf("SafeBackupVersion = %q", got)
	}
}
