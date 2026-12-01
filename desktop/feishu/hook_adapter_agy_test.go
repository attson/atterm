package feishu

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/attson/atterm/internal/proto"
	"github.com/google/uuid"
)

func TestAgyAdapter_ParseTurn(t *testing.T) {
	dir := t.TempDir()
	compactPath := filepath.Join(dir, "transcript.jsonl")
	fullPath := filepath.Join(dir, "transcript_full.jsonl")
	if err := os.WriteFile(compactPath, []byte(
		`{"type":"USER_INPUT","content":"hi"}`+"\n"+
			`{"type":"PLANNER_RESPONSE","content":"truncated...","truncated_fields":["content"]}`+"\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte(
		`{"type":"USER_INPUT","content":"hi"}`+"\n"+
			`{"type":"PLANNER_RESPONSE","content":"complete assistant answer"}`+"\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}

	a := &agyAdapter{}

	// First invocation emits TurnUserPrompt.
	turn, ok := a.ParseTurn(json.RawMessage(`{
		"hookEventName":"PreInvocation",
		"conversationId":"b51526f6-431d-4616-a995-828fea5bd199",
		"lastUserInput":"fix agy hooks",
		"invocationNum":1,
		"transcriptPath":"`+compactPath+`"
	}`), "")
	if !ok || turn.Kind != TurnUserPrompt || turn.Text != "fix agy hooks" || turn.TranscriptPath != compactPath {
		t.Fatalf("PreInvocation turn = %+v, ok=%v", turn, ok)
	}

	// Later invocation in same tool loop is ignored.
	if _, ok := a.ParseTurn(json.RawMessage(`{
		"hookEventName":"PreInvocation",
		"lastUserInput":"fix agy hooks",
		"invocationNum":2
	}`), ""); ok {
		t.Fatalf("PreInvocation invocationNum=2 should not emit TurnUserPrompt")
	}

	// PostToolUse emits TurnToolEnd.
	turn, ok = a.ParseTurn(json.RawMessage(`{
		"hookEventName":"PostToolUse",
		"toolCall":{"id":"t1","name":"run_command"},
		"error":"exit status 1"
	}`), "")
	if !ok || turn.Kind != TurnToolEnd || turn.ToolName != "run_command" || turn.ToolBody != "exit status 1" {
		t.Fatalf("PostToolUse turn = %+v, ok=%v", turn, ok)
	}

	// Stop prefers sibling transcript_full.jsonl over compact transcript.jsonl.
	turn, ok = a.ParseTurn(json.RawMessage(`{
		"hookEventName":"Stop",
		"transcriptPath":"`+compactPath+`"
	}`), "")
	if !ok || turn.Kind != TurnAssistantFinal || turn.Text != "complete assistant answer" {
		t.Fatalf("Stop turn = %+v, ok=%v", turn, ok)
	}
}

func TestHookServer_AgyFullLifecycle(t *testing.T) {
	localSID := uuid.New()
	convID := "b51526f6-431d-4616-a995-828fea5bd199"

	dir := t.TempDir()
	transcript := filepath.Join(dir, "transcript.jsonl")
	if err := os.WriteFile(transcript, []byte(
		`{"type":"PLANNER_RESPONSE","content":"done implementing agy"}`+"\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}

	disp := &recordingDispatcher{}
	sessions := &sessionsFake{known: map[string]bool{localSID.String(): true}}
	taskSink := &taskSinkFake{}
	aiSink := &aiIdentitySinkFake{}
	promptSink := &promptSinkFake{}

	h := NewHookServer(disp, sessions)
	h.SetTaskStateSink(taskSink)
	h.SetAISessionIdentitySink(aiSink)
	h.SetPromptSink(promptSink)

	send := func(hookBody string) {
		t.Helper()
		payload := map[string]any{
			"session_id": localSID.String(),
			"agent_kind": "agy",
			"hook_input": json.RawMessage(hookBody),
		}
		b, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/atterm-hook/notify", strings.NewReader(string(b)))
		req.RemoteAddr = "127.0.0.1:12345"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}

	// 1. SessionStart reports conversation identity.
	send(`{"hookEventName":"SessionStart","conversationId":"` + convID + `"}`)

	// 2. PreInvocation twice with same (conversationId, initialNumSteps, lastUserInput)
	// should record prompt & emit TurnUserPrompt only once.
	send(`{"hookEventName":"PreInvocation","conversationId":"` + convID + `","lastUserInput":"hello agy","invocationNum":0,"initialNumSteps":0,"transcriptPath":"` + transcript + `"}`)
	send(`{"hookEventName":"PreInvocation","conversationId":"` + convID + `","lastUserInput":"hello agy","invocationNum":1,"initialNumSteps":0,"transcriptPath":"` + transcript + `"}`)

	// 3. PostToolUse keeps running and emits TurnToolEnd.
	send(`{"hookEventName":"PostToolUse","conversationId":"` + convID + `","toolCall":{"id":"1","name":"read_file"}}`)

	// 4. Stop moves task state to waiting_input and emits TurnAssistantFinal.
	send(`{"hookEventName":"Stop","conversationId":"` + convID + `","transcriptPath":"` + transcript + `"}`)

	identities := aiSink.identities()
	if len(identities) == 0 || identities[0].kind != "agy" || identities[0].aiSessionID != convID {
		t.Fatalf("aiSink.identities = %+v, want agy/%s", identities, convID)
	}
	if len(promptSink.prompts) != 1 || promptSink.prompts[0] != "hello agy" {
		t.Fatalf("promptSink.prompts = %+v, want single 'hello agy'", promptSink.prompts)
	}
	wantStates := []string{
		proto.TaskStateRunning,
		proto.TaskStateRunning,
		proto.TaskStateRunning,
		proto.TaskStateWaitingInput,
	}
	gotStates := taskSink.states()
	if len(gotStates) != len(wantStates) {
		t.Fatalf("taskSink.states = %+v, want %d states", gotStates, len(wantStates))
	}
	for i, want := range wantStates {
		if gotStates[i] != want {
			t.Fatalf("taskSink.states[%d] = %q, want %q", i, gotStates[i], want)
		}
	}
	if len(disp.turns) != 3 {
		t.Fatalf("disp.turns = %+v, want 3 (prompt, toolEnd, assistantFinal)", disp.turns)
	}
	if disp.turns[0].Kind != TurnUserPrompt || disp.turns[0].Text != "hello agy" {
		t.Fatalf("turn[0] = %+v", disp.turns[0])
	}
	if disp.turns[1].Kind != TurnToolEnd || disp.turns[1].ToolName != "read_file" {
		t.Fatalf("turn[1] = %+v", disp.turns[1])
	}
	if disp.turns[2].Kind != TurnAssistantFinal || disp.turns[2].Text != "done implementing agy" {
		t.Fatalf("turn[2] = %+v", disp.turns[2])
	}
}
