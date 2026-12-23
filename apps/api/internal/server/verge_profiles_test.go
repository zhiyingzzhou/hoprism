package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestVergeScriptOrderAndIsolation(test *testing.T) {
	const source = `rules: ["MATCH,DIRECT"]`
	script := `function main(config,name){config.hosts[name]=config.hosts.stage;config.secret="ignored";config.dns={listen:"0.0.0.0:1",enable:true};return config}`
	config, err := normalizeWith(test.Context(), ProfileInput{Name: "sample", Content: source, Script: &script, Override: "hosts:\n  stage: two"}, nil, subscriptionFetch{}, Enhancements{Merge: "hosts:\n  stage: one", Script: `function main(config){config.hosts.initial=config.hosts.stage;return config}`})
	if err != nil {
		test.Fatal(err)
	}
	hosts := obj(config["hosts"])
	if hosts["initial"] != "one" || hosts["sample"] != "two" || config["secret"] != nil || obj(config["dns"])["listen"] != nil {
		test.Fatalf("unexpected configuration: %v", config)
	}
	checkProfile := func(name string) {
		test.Helper()
		const probe = `function main(config, name) {
			if ("profileOwner" in globalThis) throw new Error("shared context");
			globalThis.profileOwner = name;
			console.info(name);
			config.owner = name;
			return config;
		}`
		var trace []ScriptEntry
		result, err := runProfileScript(test.Context(), make(chan struct{}, 2), object{}, name, probe, &trace)
		if err != nil || result["owner"] != name || len(trace) != 1 || trace[0].Message != name {
			test.Fatalf("independent script context for %q: result %v, log %v, error %v", name, result, trace, err)
		}
	}
	checkProfile("first")
	deadline, cancel := context.WithTimeout(test.Context(), 6*time.Second)
	defer cancel()
	const loop = `function main(){globalThis.profileOwner="timeout";while(true){}}`
	if _, err = runProfileScript(deadline, make(chan struct{}, 2), object{}, "timeout", loop, nil); !errors.Is(err, errScriptExecutionTimeout) {
		test.Fatal("nonterminating script must report its execution deadline", err)
	}
	caller, stop := context.WithTimeout(test.Context(), 100*time.Millisecond)
	defer stop()
	if _, err = runProfileScript(caller, make(chan struct{}, 2), object{}, "cancelled", loop, nil); !errors.Is(err, context.DeadlineExceeded) {
		test.Fatal("a shorter caller deadline must interrupt the script", err)
	}
	checkProfile("second")
}
func TestScriptConsoleBoundAndScope(test *testing.T) {
	var trace []ScriptEntry
	local := `function main(config){console.error('local-only');return config}`
	_, err := normalizeWith(test.Context(), ProfileInput{Name: "work", Content: `rules: ["MATCH,DIRECT"]`, Script: &local}, nil, subscriptionFetch{}, Enhancements{Script: `function main(config,name){console.info(name);for(let index=0;index<150;index++)console.log('x'.repeat(3000));return config}`}, &trace)
	if err != nil || len(trace) != 100 || trace[0].Level != "info" || trace[0].Message != "work" || len(trace[1].Message) != 1024 {
		test.Fatalf("unexpected console count %d: %v", len(trace), err)
	}
}
func TestVergeFeedOptionsAndProxy(test *testing.T) {
	const agent = "fixture-download-agent"
	origin := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.UserAgent() != agent {
			test.Errorf("wrong user agent: %s", request.UserAgent())
		}
		writer.Header().Set("Subscription-Userinfo", "upload=10; download=20; total=100")
		writer.Header().Set("Content-Disposition", `attachment; filename="Fixture.yaml"`)
		writer.Header().Set("Profile-Update-Interval", "6")
		writer.Header().Set("Profile-Web-Page-Url", "https://example.invalid/subscription#help")
		_, _ = io.WriteString(writer, `rules: ["MATCH,DIRECT"]`)
	}))
	defer origin.Close()
	destination, _ := url.Parse(origin.URL)
	proxy := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != "CONNECT" || request.Host != destination.Host {
			test.Errorf("unexpected CONNECT")
			writer.WriteHeader(400)
			return
		}
		remote, err := net.Dial("tcp", destination.Host)
		if err != nil {
			test.Error(err)
			return
		}
		defer func() { _ = remote.Close() }()
		conn, _, err := writer.(http.Hijacker).Hijack()
		if err != nil {
			test.Error(err)
			return
		}
		defer func() { _ = conn.Close() }()
		_, _ = io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		go func() { _, _ = io.Copy(remote, conn) }()
		_, _ = io.Copy(conn, remote)
	}))
	defer proxy.Close()
	upstream, _ := url.Parse(proxy.URL)
	agentName := agent
	meta := http.Header{}
	settings := subscriptionFetch{Options: ProfileOptions{UserAgent: &agentName}, Proxy: upstream, Metadata: meta}
	raw, err := readSubscription(test.Context(), origin.URL, []string{destination.Hostname()}, settings)
	if err != nil || !strings.Contains(raw, "MATCH,DIRECT") || meta.Get("Profile-Update-Interval") != "6" {
		test.Fatal(err, meta)
	}
	if _, err = readSubscription(test.Context(), origin.URL, nil, settings); err == nil {
		test.Fatal("proxy must not bypass source policy")
	}
	dashboard := isolatedApp(test, origin.URL)
	seedTrustedHosts(test, dashboard, destination.Hostname())
	enabled := true
	info, err := dashboard.saveProfile(test.Context(), "fixture", ProfileInput{Url: origin.URL, Option: &ProfileOptions{UserAgent: &agentName, AllowAutoUpdate: &enabled}}, true, "configured")
	if err != nil {
		test.Fatal(err)
	}
	if info.Interval != 360 || info.Name != "Fixture.yaml" || ptr(info.Home) != "https://example.invalid/subscription#help" || ptr(info.Usage)["total"] != 100 {
		test.Fatal(info)
	}
	if _, err = dashboard.db.Exec(`UPDATE profiles SET summary=json_remove(summary,'$.host'),input=json_set(input,'$.url','https://subscription.invalid/private?token=test') WHERE id='fixture'`); err != nil {
		test.Fatal(err)
	}
	items, err := dashboard.profiles()
	if err != nil || len(items) != 1 || ptr(items[0].Host) != "subscription.invalid" {
		test.Fatalf("legacy profile must expose only the source hostname: %v", err)
	}
}

func TestProfileConcurrentMetadataAndYAMLSyntaxErrors(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	seedPrimaryBackend(test, dashboard, "http://controller.fixture.invalid:9090", "")

	// Create a local profile.
	createdResp := requestWorkspace(test, dashboard, "POST", "/backends/primary/profiles", ProfileInput{
		Name:    "concurrent-test",
		Content: "proxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n",
	}, "", http.StatusCreated)
	var created Profile
	if err := json.Unmarshal(createdResp.Body.Bytes(), &created); err != nil {
		test.Fatal(err)
	}

	// Tab B reads the profile and captures its revision.
	var tabBInput ProfileInput
	readResp := requestWorkspace(test, dashboard, "GET", "/backends/primary/profiles/"+created.Id, nil, "", http.StatusOK)
	if err := json.Unmarshal(readResp.Body.Bytes(), &tabBInput); err != nil {
		test.Fatal(err)
	}
	if ptr(tabBInput.Revision) == "" {
		test.Fatal("ReadProfile must return a revision token")
	}

	// Tab A updates YAML via the documents endpoint.
	docResp := requestWorkspace(test, dashboard, "GET", "/backends/primary/documents/profile/"+created.Id, nil, "", http.StatusOK)
	var doc ProfileDocument
	if err := json.Unmarshal(docResp.Body.Bytes(), &doc); err != nil {
		test.Fatal(err)
	}
	updatedYAML := "proxies: []\nproxy-groups: []\nrules:\n  - DOMAIN,qa-draft-1210.test,DIRECT\n  - MATCH,DIRECT\n"
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/documents/profile/"+created.Id, ProfileDocument{
		Text:     updatedYAML,
		Revision: doc.Revision,
	}, "", http.StatusOK)

	// Tab B saves only description with preserveContent: true, preserving Tab A's YAML.
	tabBInput.Desc = new("tab B description")
	tabBInput.PreserveContent = new(true)
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/profiles/"+created.Id, tabBInput, "", http.StatusNoContent)

	var afterMeta ProfileInput
	afterResp := requestWorkspace(test, dashboard, "GET", "/backends/primary/profiles/"+created.Id, nil, "", http.StatusOK)
	if err := json.Unmarshal(afterResp.Body.Bytes(), &afterMeta); err != nil {
		test.Fatal(err)
	}
	if ptr(afterMeta.Desc) != "tab B description" || !strings.Contains(afterMeta.Content, "qa-draft-1210.test") {
		test.Fatalf("metadata edit lost YAML or desc: desc=%q content=%q", ptr(afterMeta.Desc), afterMeta.Content)
	}
	if afterMeta.PreserveContent != nil {
		test.Fatal("transient preserveContent leaked into ReadProfile")
	}

	// Stale metadata edit with an old revision returns 409 Conflict.
	tabBInput.Desc = new("stale overwrite")
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/profiles/"+created.Id, tabBInput, "", http.StatusConflict)

	// Stale full content edit with an old revision returns 409 Conflict.
	tabBInput.PreserveContent = new(false)
	tabBInput.Content = "rules:\n  - MATCH,REJECT\n"
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/profiles/"+created.Id, tabBInput, "", http.StatusConflict)

	// Invalid YAML syntax reports a YAML syntax error instead of a missing-nodes error.
	invalidResp := requestWorkspace(test, dashboard, "PUT", "/backends/primary/documents/profile/"+created.Id, ProfileDocument{
		Text:     "proxy-groups: [",
		Revision: versionedText(updatedYAML).Revision,
	}, "", http.StatusUnprocessableEntity)
	if body := invalidResp.Body.String(); !strings.Contains(body, "YAML 格式错误") || strings.Contains(body, "没有找到可用节点") {
		test.Fatalf("expected YAML syntax error, got: %s", body)
	}
}
