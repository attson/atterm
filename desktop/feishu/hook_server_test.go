// desktop/feishu/hook_server_test.go
package feishu

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

type recordingDispatcher struct {
	mu      sync.Mutex
	waiting []WaitingInputDispatchEvent
	turns   []TurnEvent
}

func (r *recordingDispatcher) DispatchWaitingInput(ctx context.Context, ev WaitingInputDispatchEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.waiting = append(r.waiting, ev)
}

func (r *recordingDispatcher) DispatchTurn(sessionID string, ev TurnEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.turns = append(r.turns, ev)
}

type sessionsFake struct {
	known map[string]bool
}

func (f *sessionsFake) Exists(sid uuid.UUID) bool { return f.known[sid.String()] }

func (f *sessionsFake) Inject(uuid.UUID, string) error { return nil }

func TestHookServer_HappyPath(t *testing.T) {
	disp := &recordingDispatcher{}
	sid := uuid.MustParse("00000000-0000-0000-0000-000000000099")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	h := NewHookServer(disp, sessions)

	body := mustJSONBytes(t, hookNotifyRequest{
		SessionID: sid.String(),
		AgentKind: "claude-code",
		HookInput: json.RawMessage(`{"hook_event_name":"PreToolUse","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"go?","options":[]}]}}`),
	})
	req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:5555"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
	}
	disp.mu.Lock()
	defer disp.mu.Unlock()
	if len(disp.waiting) != 1 {
		t.Fatalf("expected 1 dispatch, got %d", len(disp.waiting))
	}
	if disp.waiting[0].QuestionText == "" {
		t.Fatalf("expected question text")
	}
}

func TestHookServer_ForwardsOptionsToDispatcher(t *testing.T) {
	disp := &recordingDispatcher{}
	sid := uuid.MustParse("00000000-0000-0000-0000-0000000000bb")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	h := NewHookServer(disp, sessions)

	body := mustJSONBytes(t, hookNotifyRequest{
		SessionID: sid.String(),
		AgentKind: "claude-code",
		HookInput: json.RawMessage(`{
		  "hook_event_name": "PreToolUse",
		  "tool_name": "AskUserQuestion",
		  "tool_input": {"questions": [{
		    "question": "Pick one",
		    "options": [
		      {"label":"A","description":"alpha"},
		      {"label":"B","description":"beta"}
		    ]
		  }]}
		}`),
	})
	req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:5555"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
	}
	disp.mu.Lock()
	defer disp.mu.Unlock()
	if len(disp.waiting) != 1 {
		t.Fatalf("expected 1 dispatch, got %d", len(disp.waiting))
	}
	got := disp.waiting[0]
	if len(got.Options) != 2 || got.Options[0].Label != "A" || got.Options[1].Label != "B" {
		t.Fatalf("Options dropped on the way to dispatcher: %+v", got.Options)
	}
}

// TestHookServer_SetDispatcher verifies a runtime dispatcher swap (as happens
// on a relay login/logout) routes subsequent hook events to the new dispatcher
// without restarting the listener.
func TestHookServer_SetDispatcher(t *testing.T) {
	sid := uuid.MustParse("00000000-0000-0000-0000-0000000000aa")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	first := &recordingDispatcher{}
	h := NewHookServer(first, sessions)

	post := func() {
		body := mustJSONBytes(t, hookNotifyRequest{
			SessionID: sid.String(),
			AgentKind: "claude-code",
			HookInput: json.RawMessage(`{"hook_event_name":"PreToolUse","tool_name":"AskUserQuestion","tool_input":{"question":"go?"}}`),
		})
		req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:5555"
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
		}
	}

	post()
	second := &recordingDispatcher{}
	h.SetDispatcher(second)
	post()

	first.mu.Lock()
	defer first.mu.Unlock()
	second.mu.Lock()
	defer second.mu.Unlock()
	if len(first.waiting) != 1 {
		t.Fatalf("first dispatcher: want 1 event before swap, got %d", len(first.waiting))
	}
	if len(second.waiting) != 1 {
		t.Fatalf("second dispatcher: want 1 event after swap, got %d", len(second.waiting))
	}
}

func TestHookServer_UnknownSession(t *testing.T) {
	disp := &recordingDispatcher{}
	sessions := &sessionsFake{known: map[string]bool{}}
	h := NewHookServer(disp, sessions)

	body := mustJSONBytes(t, hookNotifyRequest{
		SessionID: uuid.New().String(),
		AgentKind: "claude-code",
		HookInput: json.RawMessage(`{}`),
	})
	req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:5555"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusNotFound {
		t.Fatalf("status=%d", rr.Code)
	}
}

func TestHookServer_RejectsRemoteAddr(t *testing.T) {
	h := NewHookServer(&recordingDispatcher{}, &sessionsFake{})
	req := httptest.NewRequest("POST", "/atterm-hook/notify", strings.NewReader("{}"))
	req.RemoteAddr = "10.0.0.1:5555"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusForbidden {
		t.Fatalf("status=%d", rr.Code)
	}
}

func TestHookServer_OversizeBody(t *testing.T) {
	h := NewHookServer(&recordingDispatcher{}, &sessionsFake{})
	big := bytes.Repeat([]byte("x"), 130*1024)
	req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(big))
	req.RemoteAddr = "127.0.0.1:5555"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status=%d", rr.Code)
	}
}

func TestHookServer_BindLocalhost(t *testing.T) {
	h := NewHookServer(&recordingDispatcher{}, &sessionsFake{})
	addr, srv, err := h.Start()
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer srv.Close()
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	if host != "127.0.0.1" {
		t.Fatalf("expected loopback bind, got %q", host)
	}
	_ = atomic.AddInt32(new(int32), 1)
}

func TestHookServer_FiresSuspectOnUnknownAgentKind(t *testing.T) {
	disp := &recordingDispatcher{}
	sid := uuid.New()
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	srv := NewHookServer(disp, sessions)

	var suspectCalled int
	srv.SetSuspectCallback(func() { suspectCalled++ })

	addr, server, err := srv.Start()
	if err != nil {
		t.Fatal(err)
	}
	defer server.Shutdown(context.Background())

	body := bytes.NewBufferString(`{"session_id":"` + sid.String() +
		`","agent_kind":"made-up","hook_input":{}}`)
	resp, err := http.Post("http://"+addr+"/atterm-hook/notify",
		"application/json", body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Errorf("status = %d; want 200", resp.StatusCode)
	}
	if suspectCalled != 1 {
		t.Errorf("suspectCalled = %d; want 1", suspectCalled)
	}
}

func mustJSONBytes(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

type taskSinkFake struct {
	mu              sync.Mutex
	calls           []string
	sessionIDs      []uuid.UUID
	conversationIDs []string
}

type codexSessionResolverFake struct {
	byConversation map[string]uuid.UUID
}

func (f *codexSessionResolverFake) ResolveCodexSession(aiSessionID string) (uuid.UUID, bool) {
	sid, ok := f.byConversation[aiSessionID]
	return sid, ok
}

type aiIdentityCall struct {
	sid, kind, aiSessionID string
}

type aiIdentitySinkFake struct {
	mu    sync.Mutex
	calls []aiIdentityCall
}

func (f *aiIdentitySinkFake) ApplyHookAISessionIdentity(sid uuid.UUID, kind, aiSessionID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, aiIdentityCall{sid: sid.String(), kind: kind, aiSessionID: aiSessionID})
}

func (f *aiIdentitySinkFake) identities() []aiIdentityCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]aiIdentityCall(nil), f.calls...)
}

type promptSinkFake struct {
	mu         sync.Mutex
	prompts    []string
	sessionIDs []uuid.UUID
}

func (f *promptSinkFake) RecordPrompt(sessionID uuid.UUID, prompt string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessionIDs = append(f.sessionIDs, sessionID)
	f.prompts = append(f.prompts, prompt)
	return nil
}

func TestHookServer_RecordsVerifiedClaudePrompts(t *testing.T) {
	sid := uuid.MustParse("00000000-0000-0000-0000-0000000000cc")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	sink := &promptSinkFake{}
	h := NewHookServer(nil, sessions)
	h.SetPromptSink(sink)

	for _, tc := range []struct {
		agent string
		body  string
	}{
		{agent: "claude-code", body: `{"hook_event_name":"UserPromptSubmit","prompt":"review this diff"}`},
		// Codex prompt history comes from its PTY-bound rollout stream. Ignoring
		// the hook copy prevents one submitted prompt from counting twice.
		{agent: "codex", body: `{"hook_event_name":"UserPromptSubmit","prompt":"push and create mr"}`},
	} {
		body := mustJSONBytes(t, hookNotifyRequest{
			SessionID: sid.String(), AgentKind: tc.agent, HookInput: json.RawMessage(tc.body),
		})
		req := httptest.NewRequest(http.MethodPost, "/atterm-hook/notify", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:5555"
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", tc.agent, rr.Code, rr.Body.String())
		}
	}

	sink.mu.Lock()
	defer sink.mu.Unlock()
	want := []string{"review this diff"}
	if !reflect.DeepEqual(sink.prompts, want) {
		t.Fatalf("recorded prompts = %q, want %q", sink.prompts, want)
	}
	if !reflect.DeepEqual(sink.sessionIDs, []uuid.UUID{sid}) {
		t.Fatalf("recorded session ids = %v, want %s", sink.sessionIDs, sid)
	}
}

func TestHookServer_DoesNotRecordUnverifiedPromptSources(t *testing.T) {
	knownSID := uuid.MustParse("00000000-0000-0000-0000-0000000000dd")
	sessions := &sessionsFake{known: map[string]bool{knownSID.String(): true}}
	sink := &promptSinkFake{}
	h := NewHookServer(nil, sessions)
	h.SetPromptSink(sink)

	cases := []hookNotifyRequest{
		{SessionID: uuid.NewString(), AgentKind: "claude-code", HookInput: json.RawMessage(`{"hook_event_name":"UserPromptSubmit","prompt":"unknown session"}`)},
		{SessionID: knownSID.String(), AgentKind: "made-up", HookInput: json.RawMessage(`{"hook_event_name":"UserPromptSubmit","prompt":"unknown agent"}`)},
		{SessionID: knownSID.String(), AgentKind: "codex", HookInput: json.RawMessage(`{"hook_event_name":"Stop","prompt":"wrong event"}`)},
		{SessionID: knownSID.String(), AgentKind: "claude-code", HookInput: json.RawMessage(`{"hook_event_name":"UserPromptSubmit","prompt":""}`)},
	}
	for _, payload := range cases {
		body := mustJSONBytes(t, payload)
		req := httptest.NewRequest(http.MethodPost, "/atterm-hook/notify", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:5555"
		h.ServeHTTP(httptest.NewRecorder(), req)
	}

	sink.mu.Lock()
	defer sink.mu.Unlock()
	if len(sink.prompts) != 0 {
		t.Fatalf("unverified sources recorded prompts: %q", sink.prompts)
	}
}

func TestHookHasPromptField(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
		want bool
	}{
		{name: "text", raw: `{"prompt":"private text"}`, want: true},
		{name: "null", raw: `{"prompt":null}`, want: true},
		{name: "absent", raw: `{"hook_event_name":"Stop"}`, want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := hookHasPromptField(json.RawMessage(tc.raw)); got != tc.want {
				t.Fatalf("hookHasPromptField() = %v, want %v", got, tc.want)
			}
		})
	}
}

func (f *taskSinkFake) ApplyHookTaskState(sid uuid.UUID, state string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, state)
	f.sessionIDs = append(f.sessionIDs, sid)
	f.conversationIDs = append(f.conversationIDs, "")
}

func (f *taskSinkFake) ApplyCodexHookTaskState(sid uuid.UUID, aiSessionID, state string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, state)
	f.sessionIDs = append(f.sessionIDs, sid)
	f.conversationIDs = append(f.conversationIDs, aiSessionID)
}

func (f *taskSinkFake) ApplyAgyHookTaskState(sid uuid.UUID, aiSessionID, state string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, state)
	f.sessionIDs = append(f.sessionIDs, sid)
	f.conversationIDs = append(f.conversationIDs, aiSessionID)
}

func (f *taskSinkFake) states() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *taskSinkFake) sessions() []uuid.UUID {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]uuid.UUID(nil), f.sessionIDs...)
}

func (f *taskSinkFake) conversations() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.conversationIDs...)
}

func postHook(t *testing.T, h *HookServer, sid uuid.UUID, agent, hookInput string) {
	t.Helper()
	body := mustJSONBytes(t, hookNotifyRequest{
		SessionID: sid.String(),
		AgentKind: agent,
		HookInput: json.RawMessage(hookInput),
	})
	req := httptest.NewRequest("POST", "/atterm-hook/notify", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:5555"
	h.ServeHTTP(httptest.NewRecorder(), req)
}

func TestHookServer_ForwardsTaskState(t *testing.T) {
	sid := uuid.MustParse("00000000-0000-0000-0000-0000000000aa")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	sink := &taskSinkFake{}
	h.SetTaskStateSink(sink)

	postHook(t, h, sid, "claude-code", `{"hook_event_name":"Stop"}`)

	if got := sink.states(); len(got) != 1 || got[0] != "waiting_input" {
		t.Fatalf("sink states = %v, want [waiting_input]", got)
	}
}

// Events with no state meaning must not reach the sink at all — the sink is
// authoritative, so a spurious call would overwrite a real state.
func TestHookServer_IgnoresNonStateEvents(t *testing.T) {
	sid := uuid.MustParse("00000000-0000-0000-0000-0000000000bb")
	sessions := &sessionsFake{known: map[string]bool{sid.String(): true}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	sink := &taskSinkFake{}
	h.SetTaskStateSink(sink)

	postHook(t, h, sid, "claude-code", `{"hook_event_name":"SessionStart"}`)

	if got := sink.states(); len(got) != 0 {
		t.Fatalf("sink states = %v, want none", got)
	}
}

// A POST for a session this host does not know is rejected before any consumer
// runs; the task sink must not be an exception.
func TestHookServer_UnknownSessionReachesNoSink(t *testing.T) {
	sessions := &sessionsFake{known: map[string]bool{}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	sink := &taskSinkFake{}
	h.SetTaskStateSink(sink)

	postHook(t, h, uuid.New(), "claude-code", `{"hook_event_name":"Stop"}`)

	if got := sink.states(); len(got) != 0 {
		t.Fatalf("sink states = %v, want none", got)
	}
}

func TestHookServer_RoutesCodexByInnerConversationID(t *testing.T) {
	conversationID := "01a17b28-7aff-72c1-b292-a4510d537d46"
	wantSID := uuid.MustParse("00000000-0000-0000-0000-0000000000cc")
	staleDaemonSID := uuid.MustParse("00000000-0000-0000-0000-0000000000dd")
	sessions := &sessionsFake{known: map[string]bool{
		wantSID.String():        true,
		staleDaemonSID.String(): true,
	}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	h.SetCodexSessionResolver(&codexSessionResolverFake{byConversation: map[string]uuid.UUID{
		conversationID: wantSID,
	}})
	sink := &taskSinkFake{}
	h.SetTaskStateSink(sink)

	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"UserPromptSubmit","session_id":"`+conversationID+`"}`)
	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"PermissionRequest","session_id":"`+conversationID+`"}`)

	want := []string{"running", "waiting_input"}
	got := sink.states()
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("sink states = %v, want %v", got, want)
	}
	if gotSessions := sink.sessions(); !reflect.DeepEqual(gotSessions, []uuid.UUID{wantSID, wantSID}) {
		t.Fatalf("sink sessions = %v, want only %s", gotSessions, wantSID)
	}
	if gotConversations := sink.conversations(); !reflect.DeepEqual(gotConversations, []string{conversationID, conversationID}) {
		t.Fatalf("sink conversations = %v, want only %s", gotConversations, conversationID)
	}
}

func TestHookServer_ForwardsCodexSessionStartIdentity(t *testing.T) {
	localSID := uuid.MustParse("00000000-0000-0000-0000-0000000000dd")
	staleDaemonSID := uuid.MustParse("00000000-0000-0000-0000-0000000000de")
	aiSID := "01a17b28-7aff-72c1-b292-a4510d537d46"
	sessions := &sessionsFake{known: map[string]bool{localSID.String(): true, staleDaemonSID.String(): true}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	h.SetCodexSessionResolver(&codexSessionResolverFake{byConversation: map[string]uuid.UUID{aiSID: localSID}})
	sink := &aiIdentitySinkFake{}
	h.SetAISessionIdentitySink(sink)

	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"SessionStart","session_id":"`+aiSID+`"}`)

	want := []aiIdentityCall{{sid: localSID.String(), kind: "codex", aiSessionID: aiSID}}
	if got := sink.identities(); !reflect.DeepEqual(got, want) {
		t.Fatalf("identity calls = %+v, want %+v", got, want)
	}
}

func TestHookServer_DropsUnboundCodexHooksBeforeConsumers(t *testing.T) {
	staleDaemonSID := uuid.MustParse("00000000-0000-0000-0000-0000000000ef")
	aiSID := "01a17b28-7aff-72c1-b292-a4510d537d46"
	h := NewHookServer(&recordingDispatcher{}, &sessionsFake{known: map[string]bool{staleDaemonSID.String(): true}})
	h.SetCodexSessionResolver(&codexSessionResolverFake{byConversation: map[string]uuid.UUID{}})
	taskSink := &taskSinkFake{}
	identitySink := &aiIdentitySinkFake{}
	h.SetTaskStateSink(taskSink)
	h.SetAISessionIdentitySink(identitySink)

	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"UserPromptSubmit","session_id":"`+aiSID+`"}`)
	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"SessionStart","session_id":"`+aiSID+`"}`)
	postHook(t, h, staleDaemonSID, "codex", `{"hook_event_name":"Stop","session_id":"not-a-uuid"}`)

	if got := taskSink.states(); len(got) != 0 {
		t.Fatalf("unbound hook reached task sink: %v", got)
	}
	if got := identitySink.identities(); len(got) != 0 {
		t.Fatalf("unbound hook reached identity sink: %+v", got)
	}
}

func TestHookServer_RejectsNonAuthoritativeAIIdentityEvents(t *testing.T) {
	localSID := uuid.MustParse("00000000-0000-0000-0000-0000000000ee")
	sessions := &sessionsFake{known: map[string]bool{localSID.String(): true}}
	h := NewHookServer(&recordingDispatcher{}, sessions)
	sink := &aiIdentitySinkFake{}
	h.SetAISessionIdentitySink(sink)

	for _, tc := range []struct {
		agent string
		body  string
	}{
		{agent: "codex", body: `{"hook_event_name":"PreToolUse","session_id":"01a17b28-7aff-72c1-b292-a4510d537d46"}`},
		{agent: "codex", body: `{"hook_event_name":"SessionStart","session_id":"not-a-uuid"}`},
		{agent: "claude-code", body: `{"hook_event_name":"SessionStart","session_id":"01a17b28-7aff-72c1-b292-a4510d537d46"}`},
	} {
		postHook(t, h, localSID, tc.agent, tc.body)
	}

	if got := sink.identities(); len(got) != 0 {
		t.Fatalf("non-authoritative events reached identity sink: %+v", got)
	}
}
