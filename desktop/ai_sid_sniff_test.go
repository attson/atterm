package main

import "testing"

// computeResumeArgs must never produce a command-replay fallback for aider —
// the recovery design refuses to resume without a precise id.
func TestComputeResumeArgs_AiderReturnsNil(t *testing.T) {
	if got := computeResumeArgs("aider", "", "aider --model gpt-4"); got != nil {
		t.Fatalf("aider with no id: want nil, got %v", got)
	}
	if got := computeResumeArgs("aider", "some-id", "aider"); got != nil {
		t.Fatalf("aider with id: want nil (no id-based resume), got %v", got)
	}
}

func TestComputeResumeArgs_ClaudeCodex(t *testing.T) {
	cases := []struct {
		kind, sid string
		want      []string
	}{
		{"claude", "abc", []string{"claude", "--resume", "abc"}},
		{"codex", "xyz", []string{"codex", "resume", "xyz"}},
		{"agy", "7b0e1e6f-4d92-4161-9c8e-0b1a64f51234", []string{"agy", "--resume", "7b0e1e6f-4d92-4161-9c8e-0b1a64f51234"}},
		{"claude", "", nil}, // no id → no resume
		{"agy", "", nil},
		{"unknown", "abc", nil},
	}
	for _, c := range cases {
		got := computeResumeArgs(c.kind, c.sid, "")
		if len(got) != len(c.want) {
			t.Fatalf("%s/%q: got %v want %v", c.kind, c.sid, got, c.want)
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Fatalf("%s/%q: got %v want %v", c.kind, c.sid, got, c.want)
			}
		}
	}
}

// TestComputeResumeArgs_ClaudePreservesFlags verifies the recovered claude
// resume command carries the flags the user originally launched with
// (--permission-mode, --model, ...) — the reported bug was that they were lost.
func TestComputeResumeArgs_ClaudePreservesFlags(t *testing.T) {
	eq := func(got, want []string) bool {
		if len(got) != len(want) {
			return false
		}
		for i := range got {
			if got[i] != want[i] {
				return false
			}
		}
		return true
	}
	cases := []struct {
		name, cmd string
		want      []string
	}{
		{
			"permission-mode preserved",
			"claude --permission-mode bypassPermissions",
			[]string{"claude", "--resume", "id1", "--permission-mode", "bypassPermissions"},
		},
		{
			"dangerously-skip + model preserved",
			"claude --dangerously-skip-permissions --model opus",
			[]string{"claude", "--resume", "id1", "--dangerously-skip-permissions", "--model", "opus"},
		},
		{
			// Second-recovery cycle: the previously injected `--resume <old>`
			// must be stripped so we don't double-resume, flags kept.
			"strip prior --resume, keep flag",
			"claude --resume oldsid --permission-mode bypassPermissions",
			[]string{"claude", "--resume", "id1", "--permission-mode", "bypassPermissions"},
		},
		{
			"strip --continue",
			"claude --continue --model opus",
			[]string{"claude", "--resume", "id1", "--model", "opus"},
		},
		{
			"strip --resume= form",
			"claude --resume=oldsid --model opus",
			[]string{"claude", "--resume", "id1", "--model", "opus"},
		},
		{
			// --resume followed by another flag must NOT swallow that flag.
			"resume without value does not eat next flag",
			"claude --resume --verbose",
			[]string{"claude", "--resume", "id1", "--verbose"},
		},
		{
			"env prefix + wrapper skipped",
			"FOO=bar sudo claude --permission-mode plan",
			[]string{"claude", "--resume", "id1", "--permission-mode", "plan"},
		},
		{
			"binary path token dropped",
			"/usr/local/bin/claude --model opus",
			[]string{"claude", "--resume", "id1", "--model", "opus"},
		},
		{
			// Bug: a value-taking flag left without its value (corrupted /
			// self-propagated command line) must be dropped, not re-injected —
			// otherwise claude exits with "option '--permission-mode <mode>'
			// argument missing" and recovery fails on every restart.
			"drop value-flag missing its value at end",
			"claude --permission-mode",
			[]string{"claude", "--resume", "id1"},
		},
		{
			"drop value-flag when followed by another flag",
			"claude --permission-mode --dangerously-skip-permissions",
			[]string{"claude", "--resume", "id1", "--dangerously-skip-permissions"},
		},
		{
			// The self-propagation case from the field: a prior corrupted resume
			// line. Strip the old --resume, drop the valueless --permission-mode.
			"strip prior resume and drop valueless flag",
			"claude --resume oldsid --permission-mode",
			[]string{"claude", "--resume", "id1"},
		},
		{
			"no flags",
			"claude",
			[]string{"claude", "--resume", "id1"},
		},
		{
			"empty command line falls back",
			"",
			[]string{"claude", "--resume", "id1"},
		},
	}
	for _, c := range cases {
		got := computeResumeArgs("claude", "id1", c.cmd)
		if !eq(got, c.want) {
			t.Fatalf("%s: computeResumeArgs(claude, id1, %q) = %v want %v", c.name, c.cmd, got, c.want)
		}
	}
}

func TestComputeResumeArgs_AgyPreservesFlags(t *testing.T) {
	cases := []struct {
		name, cmd string
		want      []string
	}{
		{
			"model and effort preserved",
			"agy --model gemini-3.8-flash-high --effort high",
			[]string{"agy", "--resume", "sid1", "--model", "gemini-3.8-flash-high", "--effort", "high"},
		},
		{
			"boolean flags preserved",
			"agy --dangerously-skip-permissions --sandbox",
			[]string{"agy", "--resume", "sid1", "--dangerously-skip-permissions", "--sandbox"},
		},
		{
			"old resume and print stripped",
			"agy --resume old-sid --model flash -p",
			[]string{"agy", "--resume", "sid1", "--model", "flash"},
		},
		{
			"prompt flag stripped",
			"agy --model flash --prompt 'run'",
			[]string{"agy", "--resume", "sid1", "--model", "flash"},
		},
		{
			"valueless flag at end dropped",
			"agy --model",
			[]string{"agy", "--resume", "sid1"},
		},
	}
	for _, c := range cases {
		got := computeResumeArgs("agy", "sid1", c.cmd)
		if len(got) != len(c.want) {
			t.Fatalf("%s: computeResumeArgs(agy, sid1, %q) = %v want %v", c.name, c.cmd, got, c.want)
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Fatalf("%s: token %d = %q want %q", c.name, i, got[i], c.want[i])
			}
		}
	}
}

// Flag preservation is claude-only: codex keeps its bare resume invocation
// regardless of the original command line.
func TestComputeResumeArgs_CodexIgnoresFlags(t *testing.T) {
	got := computeResumeArgs("codex", "xyz", "codex --model o3")
	want := []string{"codex", "resume", "xyz"}
	if len(got) != len(want) {
		t.Fatalf("got %v want %v", got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("got %v want %v", got, want)
		}
	}
}

func TestClassifyAIKindFromCommand(t *testing.T) {
	cases := map[string]string{
		"claude --permission-mode bypassPermissions": "claude",
		"codex":                     "codex",
		"agy":                       "agy",
		"agy --model flash":         "agy",
		"sudo agy":                  "agy",
		"FOO=1 /usr/bin/agy":        "agy",
		"sudo claude":               "claude",
		"FOO=bar claude --resume x": "claude",
		"/usr/local/bin/claude":     "claude",
		"ls -G":                     "",
		"vim":                       "",
		"":                          "",
	}
	for cmd, want := range cases {
		if got := classifyAIKindFromCommand(cmd); got != want {
			t.Fatalf("classify(%q) = %q want %q", cmd, got, want)
		}
	}
}

func TestExplicitCodexResumeSID(t *testing.T) {
	const sid = "019fae95-43eb-7491-9341-05c156228664"
	for _, command := range []string{
		"codex resume " + sid,
		"env FOO=bar codex resume " + sid,
		"/usr/local/bin/codex resume " + sid,
	} {
		if got, ok := explicitCodexResumeSID(command); !ok || got != sid {
			t.Errorf("explicitCodexResumeSID(%q) = %q, %v", command, got, ok)
		}
	}
	for _, command := range []string{"codex resume", "codex resume --last", "codex resume not-a-uuid"} {
		if got, ok := explicitCodexResumeSID(command); !ok || got != "" {
			t.Errorf("explicitCodexResumeSID(%q) = %q, %v; want unresolved resume", command, got, ok)
		}
	}
	for _, command := range []string{"codex", "claude --resume " + sid} {
		if got, ok := explicitCodexResumeSID(command); ok || got != "" {
			t.Errorf("explicitCodexResumeSID(%q) = %q, %v; want no explicit sid", command, got, ok)
		}
	}
}

func TestExplicitAgyResumeSID(t *testing.T) {
	const sid = "b51526f6-431d-4616-a995-828fea5bd199"
	for _, command := range []string{
		"agy --resume " + sid,
		"agy -r " + sid,
		"agy --conversation " + sid,
		"agy --resume=" + sid,
		"agy -r=" + sid,
		"agy --conversation=" + sid,
		"env FOO=1 agy --resume " + sid,
		"/usr/local/bin/agy -r " + sid,
	} {
		if got, ok := explicitAgyResumeSID(command); !ok || got != sid {
			t.Errorf("explicitAgyResumeSID(%q) = %q, %v; want %q, true", command, got, ok, sid)
		}
	}
	for _, command := range []string{
		"agy --resume",
		"agy -r",
		"agy --conversation",
		"agy --resume=not-a-uuid",
		"agy -c",
		"agy --continue",
	} {
		if got, ok := explicitAgyResumeSID(command); !ok || got != "" {
			t.Errorf("explicitAgyResumeSID(%q) = %q, %v; want unresolved resume", command, got, ok)
		}
	}
	for _, command := range []string{"agy", "agy --model flash", "claude --resume " + sid} {
		if got, ok := explicitAgyResumeSID(command); ok || got != "" {
			t.Errorf("explicitAgyResumeSID(%q) = %q, %v; want no explicit sid", command, got, ok)
		}
	}
}
