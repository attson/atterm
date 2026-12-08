package main

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestAgyWorkspaceMatchesCwd(t *testing.T) {
	cases := []struct {
		uris string
		cwd  string
		want bool
	}{
		{`["file:///home/user/project"]`, "/home/user/project", true},
		{`["file:///home/user/project/"]`, "/home/user/project", true},
		{`["file:///home/user/project"]`, "/home/user/project/", true},
		{`["/home/user/project"]`, "/home/user/project", true},
		{`["file:///home/user/other", "file:///home/user/project"]`, "/home/user/project", true},
		{`["file:///home/user/other"]`, "/home/user/project", false},
		{"", "/home/user/project", false},
		{`["file:///home/user/project%20name"]`, "/home/user/project name", true},
	}
	for _, c := range cases {
		got := agyWorkspaceMatchesCwd(c.uris, c.cwd)
		if got != c.want {
			t.Errorf("agyWorkspaceMatchesCwd(%q, %q) = %v want %v", c.uris, c.cwd, got, c.want)
		}
	}
}

func TestAgyOSCIsFallbackTitle(t *testing.T) {
	cases := []struct {
		title, cwd string
		want       bool
	}{
		{"", "/home/user/project", true},
		{"agy", "/home/user/project", true},
		{"antigravity", "/home/user/project", true},
		{"~", "/home/user/project", true},
		{"/home/user/project", "/home/user/project", true},
		{"project", "/home/user/project", true},
		{"..-canvas-front", "/home/attson/Projects/Wanxin/ad-ai-canvas-front", true},
		{"..digital-human", "/home/attson/Projects/Wanxin/ai-digital-human", true},
		{"attson@pop-os:~/Projects/project", "/home/attson/Projects/project", true},
		{"..unrelated-dir", "/home/attson/Projects/Wanxin/ad-ai-canvas-front", false},
		{"My Great Task", "/home/user/project", false},
	}
	for _, c := range cases {
		got := agyOSCIsFallbackTitle(c.title, c.cwd)
		if got != c.want {
			t.Errorf("agyOSCIsFallbackTitle(%q, %q) = %v want %v", c.title, c.cwd, got, c.want)
		}
	}
}

func TestAgyBindingLifecycle(t *testing.T) {
	cwd := "/tmp/test-agy-binding"
	otherCwd := "/tmp/test-agy-binding-other"
	sid := "b51526f6-431d-4616-a995-828fea5bd199"

	release1, ok1 := tryRegisterAgyBinding(cwd, sid)
	if !ok1 || release1 == nil {
		t.Fatalf("first binding failed")
	}
	defer release1()

	if !agyBindingClaimed(cwd, sid) || !agyBindingClaimed(otherCwd, sid) {
		t.Errorf("binding should be claimed globally across cwds")
	}

	_, ok2 := tryRegisterAgyBinding(cwd, sid)
	if ok2 {
		t.Errorf("duplicate binding in same cwd should fail")
	}
	_, okOther := tryRegisterAgyBinding(otherCwd, sid)
	if okOther {
		t.Errorf("duplicate binding in different cwd should fail")
	}

	release1()

	if agyBindingClaimed(cwd, sid) {
		t.Errorf("binding should be released")
	}

	release3, ok3 := tryRegisterAgyBinding(otherCwd, sid)
	if !ok3 || release3 == nil {
		t.Errorf("rebinding after release should succeed")
	} else {
		release3()
	}
}

func TestValidateAgyConversationWorkspaceRejectsMismatchedCwd(t *testing.T) {
	dataDir := t.TempDir()
	const sid = "93577449-00b9-425f-84ef-9973b0f3224c"
	seedAgyConversationSummary(t, dataDir, sid, `["file:///project-b"]`)

	if err := validateAgyConversationWorkspace(dataDir, sid, "/project-a"); err == nil {
		t.Fatal("mismatched AGY conversation workspace was accepted")
	}
}

func TestValidateAgyConversationWorkspaceRejectsMissingMetadata(t *testing.T) {
	const sid = "93577449-00b9-425f-84ef-9973b0f3224c"
	if err := validateAgyConversationWorkspace(t.TempDir(), sid, "/project-a"); err == nil {
		t.Fatal("missing AGY conversation metadata was accepted")
	}
}

func seedAgyConversationSummary(t *testing.T, dataDir, sid, workspaceURIs string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(dataDir, "conversation_summaries.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE conversation_summaries (
		conversation_id TEXT PRIMARY KEY,
		workspace_uris TEXT DEFAULT ''
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)`,
		sid, workspaceURIs); err != nil {
		t.Fatal(err)
	}
}

func TestFindAgyCandidatesAndReadTitle(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "agy-test-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)

	dbPath := filepath.Join(tmpDir, "conversation_summaries.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	schema := `CREATE TABLE conversation_summaries (
		conversation_id TEXT PRIMARY KEY,
		title TEXT DEFAULT '',
		preview TEXT DEFAULT '',
		workspace_uris TEXT DEFAULT '',
		last_modified_time TEXT,
		parent_conversation_id TEXT DEFAULT ''
	);`
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}

	cwd := "/workspace/test-repo"
	now := time.Now()
	nowStr := now.Format(time.RFC3339)
	sid1 := "11111111-1111-1111-1111-111111111111"
	sid2 := "22222222-2222-2222-2222-222222222222"
	subSid := "44444444-4444-4444-4444-444444444444"

	// sid1: matches cwd and recent
	// sid2: different cwd
	// subSid: child subagent of sid1 in same cwd (must be excluded)
	_, err = db.Exec(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)`,
		sid1, "Refactor backend", "initial prompt", fmt.Sprintf(`["file://%s"]`, cwd), nowStr, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)`,
		sid2, "Other task", "preview", `["file:///other/dir"]`, nowStr, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)`,
		subSid, "Subagent", "sub", fmt.Sprintf(`["file://%s"]`, cwd), nowStr, sid1)
	if err != nil {
		t.Fatal(err)
	}

	candidates := findAgyCandidates(tmpDir, cwd, now)
	if len(candidates) != 1 || candidates[0] != sid1 {
		t.Fatalf("findAgyCandidates want [%s], got %v", sid1, candidates)
	}

	// Test readAgyTitle
	title, ok := readAgyTitle(tmpDir, sid1)
	if !ok || title != "Refactor backend" {
		t.Errorf("readAgyTitle = (%q, %v) want (%q, true)", title, ok, "Refactor backend")
	}

	// Test fallback to preview when title is empty, and zero timestamp falling
	// back to presence/<sid>.lock mtime.
	sid3 := "33333333-3333-3333-3333-333333333333"
	if err := os.MkdirAll(filepath.Join(tmpDir, "presence"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "presence", sid3+".lock"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)`,
		sid3, "", "This is a preview prompt", fmt.Sprintf(`["file://%s"]`, cwd), "0001-01-01 00:00:00+00:00", "")
	if err != nil {
		t.Fatal(err)
	}
	title3, ok3 := readAgyTitle(tmpDir, sid3)
	if !ok3 || title3 != "This is a preview prompt" {
		t.Errorf("readAgyTitle = (%q, %v) want (%q, true)", title3, ok3, "This is a preview prompt")
	}
	candidatesWithZero := findAgyCandidates(tmpDir, cwd, now)
	if len(candidatesWithZero) != 2 {
		t.Fatalf("findAgyCandidates with zero-time lock fallback want 2 candidates, got %v", candidatesWithZero)
	}
}
