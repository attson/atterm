package session

import (
	"encoding/json"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/attson/atterm/internal/proto"
	"github.com/google/uuid"
)

func TestPushOutThrottlesListActivityNotifications(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{TaskState: proto.TaskStateRunning})
	var notifications atomic.Int32
	s.SetActivityChangedHook(func() { notifications.Add(1) })

	s.PushOut(1, []byte("first output\n"))
	if got := notifications.Load(); got != 1 {
		t.Fatalf("notifications after first OUT = %d; want 1", got)
	}

	s.PushOut(2, []byte("same throttle window\n"))
	if got := notifications.Load(); got != 1 {
		t.Fatalf("notifications inside throttle window = %d; want 1", got)
	}

	// Avoid a slow wall-clock sleep while exercising the same monotonic-time
	// boundary used in production.
	s.mu.Lock()
	s.lastListActivityNotify = time.Now().Add(-listActivityNotifyInterval)
	s.mu.Unlock()
	s.PushOut(3, []byte("next throttle window\n"))
	if got := notifications.Load(); got != 2 {
		t.Fatalf("notifications after throttle window = %d; want 2", got)
	}
}

func TestOpaquePushOutDoesNotInferListActivity(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{TaskState: proto.TaskStateRunning})
	var notifications atomic.Int32
	s.SetMetaChangedHook(func() { notifications.Add(1) })
	s.MarkContentOpaque()

	s.PushOut(1, []byte("ciphertext"))
	if got := notifications.Load(); got != 0 {
		t.Fatalf("opaque OUT notifications = %d; want 0", got)
	}
	if got := s.Info().LastOutputAt; got != 0 {
		t.Fatalf("opaque OUT LastOutputAt = %d; want upstream metadata only", got)
	}
}

func TestUpdateSizeChangesSessionInfo(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	s.UpdateSize(132, 43)

	info := s.Info()
	if info.Cols != 132 || info.Rows != 43 {
		t.Fatalf("size = %dx%d; want 132x43", info.Cols, info.Rows)
	}
}

func TestResizeRepaintPreservesLastOutputActivity(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()
	var notifications atomic.Int32
	s.SetMetaChangedHook(func() { notifications.Add(1) })

	s.UpdateSize(120, 30)
	repaint := []byte(strings.Repeat("r", 4096))
	s.PushOut(1, repaint)

	info := s.Info()
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after resize repaint = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after resize repaint = %q; want waiting_input", info.TaskState)
	}
	if got := s.TailOutput(len(repaint)); !reflect.DeepEqual(got, repaint) {
		t.Fatalf("TailOutput after resize repaint = %q; want repaint bytes preserved", got)
	}
	if got := notifications.Load(); got != 0 {
		t.Fatalf("list activity notifications after resize repaint = %d; want 0", got)
	}
}

func TestSilenceWaitingTinyRedrawPreservesLastOutputActivity(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()
	var notifications atomic.Int32
	s.SetMetaChangedHook(func() { notifications.Add(1) })

	s.PushOut(1, []byte("blink"))

	info := s.Info()
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after tiny waiting redraw = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after tiny waiting redraw = %q; want waiting_input", info.TaskState)
	}
	if got := notifications.Load(); got != 0 {
		t.Fatalf("list notifications after tiny waiting redraw = %d; want 0", got)
	}
}

func TestSilenceWaitingSingleLargeRedrawPreservesLastOutputActivity(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()
	var activityNotifications atomic.Int32
	s.SetActivityChangedHook(func() { activityNotifications.Add(1) })

	s.PushOut(1, []byte(strings.Repeat("r", 4096)))

	info := s.Info()
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after single large redraw = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after single large redraw = %q; want waiting_input", info.TaskState)
	}
	if got := activityNotifications.Load(); got != 0 {
		t.Fatalf("activity notifications after single large redraw = %d; want 0", got)
	}
}

func TestSimultaneousLargeRedrawsPreserveIndependentSessionActivity(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	const sessionCount = 6
	sessions := make([]*Session, 0, sessionCount)
	lastOutputs := make([]int64, 0, sessionCount)
	for i := 0; i < sessionCount; i++ {
		s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
		lastOutputAt := time.Now().Add(-time.Duration(i+1) * time.Hour).Unix()
		s.mu.Lock()
		s.meta.TaskState = proto.TaskStateWaitingInput
		s.meta.LastOutputAt = lastOutputAt
		s.waitingFromSilence = true
		s.mu.Unlock()
		sessions = append(sessions, s)
		lastOutputs = append(lastOutputs, lastOutputAt)
	}

	for i, s := range sessions {
		s.PushOut(uint64(i+1), []byte(strings.Repeat("r", 4096)))
	}

	for i, s := range sessions {
		info := s.Info()
		if info.TaskState != proto.TaskStateWaitingInput || info.LastOutputAt != lastOutputs[i] {
			t.Fatalf("session %d after simultaneous redraw = state %q, LastOutputAt %d; want waiting_input, %d",
				i, info.TaskState, info.LastOutputAt, lastOutputs[i])
		}
	}
}

func TestSameSizeResizeRepaintPreservesActivity(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	// Reconnect and manual repair paths deliberately force-send the current
	// dimensions. The PTY can still repaint even though SessionInfo is unchanged.
	s.UpdateSize(80, 24)
	s.PushOut(1, []byte(strings.Repeat("r", 4096)))

	info := s.Info()
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after same-size repaint = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after same-size repaint = %q; want waiting_input", info.TaskState)
	}
}

func TestResizeClearsPendingOutputRestoreCandidate(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "32")
	t.Setenv("ATTERM_TASK_SILENCE_RESIZE_GRACE_MS", "20")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	s.PushOut(1, []byte(strings.Repeat("a", 64)))
	s.UpdateSize(120, 30)
	time.Sleep(1100 * time.Millisecond)
	s.PushOut(2, []byte(strings.Repeat("b", 64)))

	info := s.Info()
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after resize split two output bursts = %q; want waiting_input", info.TaskState)
	}
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after resize split two output bursts = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
}

func TestAcceptedSubmitRestoresSilenceWaiting(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	if !s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("\r")}) {
		t.Fatal("submit input frame was not accepted")
	}
	info := s.Info()
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after accepted submit = %q; want running", info.TaskState)
	}
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after submit without output = %d; want %d", info.LastOutputAt, lastOutputAt)
	}

	s.PushOut(1, []byte("answer"))
	if got := s.Info().LastOutputAt; got == lastOutputAt {
		t.Fatalf("LastOutputAt stayed at %d after submitted turn produced output", lastOutputAt)
	}
}

func TestNonSubmitInputDoesNotRestoreSilenceWaiting(t *testing.T) {
	tests := []struct {
		name    string
		payload []byte
	}{
		{name: "ordinary character", payload: []byte("x")},
		{name: "arrow key", payload: []byte("\x1b[A")},
		{name: "bracketed paste with newline", payload: []byte("\x1b[200~first\nsecond\x1b[201~")},
		{name: "text ending in return", payload: []byte("draft\r")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
			s.mu.Lock()
			s.meta.TaskState = proto.TaskStateWaitingInput
			s.waitingFromSilence = true
			s.mu.Unlock()

			if !s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: tt.payload}) {
				t.Fatal("input frame was not accepted")
			}
			if got := s.Info().TaskState; got != proto.TaskStateWaitingInput {
				t.Fatalf("TaskState after non-submit input = %q; want waiting_input", got)
			}
		})
	}
}

func TestAcceptedSubmitDoesNotOverrideHookWaiting(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24, Type: SessionTypeAI, TaskState: proto.TaskStateRunning})
	s.ApplyHookState(proto.TaskStateWaitingInput)

	if !s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("\r")}) {
		t.Fatal("submit input frame was not accepted")
	}
	if got := s.Info().TaskState; got != proto.TaskStateWaitingInput {
		t.Fatalf("hook-driven TaskState after submit = %q; want waiting_input", got)
	}
}

func TestResizeRepaintDoesNotTriggerWaitingKeywordHeuristic(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateIdle
	s.meta.LastOutputAt = lastOutputAt
	s.mu.Unlock()

	s.UpdateSize(100, 30)
	s.PushOut(1, []byte("Proceed? [y/N]"))

	info := s.Info()
	if info.TaskState != proto.TaskStateIdle {
		t.Fatalf("TaskState after resize prompt repaint = %q; want idle", info.TaskState)
	}
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after resize prompt repaint = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
}

func TestAcceptedSubmitEndsResizeRepaintGrace(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "4")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	s.UpdateSize(80, 24)
	if !s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("\r")}) {
		t.Fatal("input frame was not accepted")
	}
	s.PushOut(1, []byte("real output"))

	info := s.Info()
	if info.LastOutputAt == lastOutputAt {
		t.Fatalf("LastOutputAt stayed at %d after accepted input", lastOutputAt)
	}
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after accepted input output = %q; want running", info.TaskState)
	}
}

func TestConcurrentOutputAfterAcceptedSubmitEndsResizeGrace(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "4")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	callbackEntered := make(chan struct{})
	releaseCallback := make(chan struct{})
	s.SetOnInput(func() {
		close(callbackEntered)
		<-releaseCallback
	})
	outputDone := make(chan struct{})
	go func() {
		<-s.Inbound()
		s.PushOut(1, []byte("concurrent output"))
		close(outputDone)
	}()
	s.UpdateSize(80, 24)
	sendDone := make(chan bool, 1)
	go func() {
		sendDone <- s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("\r")})
	}()

	<-callbackEntered
	<-outputDone
	close(releaseCallback)
	if !<-sendDone {
		t.Fatal("input frame was not accepted")
	}
	info := s.Info()
	if info.LastOutputAt == lastOutputAt {
		t.Fatalf("LastOutputAt stayed at %d when output raced SendInbound return", lastOutputAt)
	}
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after concurrent accepted input output = %q; want running", info.TaskState)
	}
}

func TestRejectedInputDoesNotEndResizeRepaintGrace(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "4")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	s.UpdateSize(80, 24)
	for i := 0; i < inboundQueueDepth; i++ {
		if !s.SendInbound(proto.Frame{Type: proto.TypeResize}) {
			t.Fatalf("fill frame %d was not accepted", i)
		}
	}
	if s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("\r")}) {
		t.Fatal("input frame was accepted with a full queue")
	}
	s.PushOut(1, []byte("real-looking output"))

	info := s.Info()
	if info.LastOutputAt != lastOutputAt {
		t.Fatalf("LastOutputAt after rejected input = %d; want %d", info.LastOutputAt, lastOutputAt)
	}
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState after rejected input = %q; want waiting_input", info.TaskState)
	}
}

func TestOutputActivityRequiresTwoBurstsAfterResizeGraceExpires(t *testing.T) {
	t.Setenv("ATTERM_TASK_SILENCE_RESTORE_BYTES", "4")
	t.Setenv("ATTERM_TASK_SILENCE_RESIZE_GRACE_MS", "20")
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.TaskState = proto.TaskStateWaitingInput
	s.meta.LastOutputAt = lastOutputAt
	s.waitingFromSilence = true
	s.mu.Unlock()

	s.UpdateSize(80, 24)
	time.Sleep(40 * time.Millisecond)
	s.PushOut(1, []byte("real output"))
	if info := s.Info(); info.LastOutputAt != lastOutputAt || info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("first burst after resize grace = state %q, LastOutputAt %d; want waiting_input, %d",
			info.TaskState, info.LastOutputAt, lastOutputAt)
	}
	time.Sleep(1100 * time.Millisecond)
	s.PushOut(2, []byte("continued output"))

	info := s.Info()
	if info.LastOutputAt == lastOutputAt {
		t.Fatalf("LastOutputAt stayed at %d after resize grace expired", lastOutputAt)
	}
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after resize grace expired = %q; want running", info.TaskState)
	}
}

func TestSendInbound_OnInputOnlyFiresForAcceptedTypeIn(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	var fires atomic.Int32
	s.SetOnInput(func() { fires.Add(1) })

	if !s.SendInbound(proto.Frame{Type: proto.TypeResize}) {
		t.Fatal("resize frame was not accepted")
	}
	if got := fires.Load(); got != 0 {
		t.Fatalf("callback fires after resize = %d; want 0", got)
	}
	if !s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("x")}) {
		t.Fatal("input frame was not accepted")
	}
	if got := fires.Load(); got != 1 {
		t.Fatalf("callback fires after accepted input = %d; want 1", got)
	}
}

func TestSendInbound_OnInputDoesNotFireWhenQueueIsFull(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	var fires atomic.Int32
	s.SetOnInput(func() { fires.Add(1) })

	for i := 0; i < inboundQueueDepth; i++ {
		if !s.SendInbound(proto.Frame{Type: proto.TypeResize}) {
			t.Fatalf("fill frame %d was not accepted", i)
		}
	}
	if s.SendInbound(proto.Frame{Type: proto.TypeIn, Payload: []byte("x")}) {
		t.Fatal("input frame was accepted with a full queue")
	}
	if got := fires.Load(); got != 0 {
		t.Fatalf("callback fires after rejected input = %d; want 0", got)
	}
}

func TestPushOutTracksTaskLifecycleFromOSC133(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	if changed := s.PushOut(1, []byte("\x1b]133;C;go test ./...\x07")); !changed {
		t.Fatalf("PushOut(C) changed = false; want true")
	}
	info := s.Info()
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after C = %q; want running", info.TaskState)
	}
	if info.CurrentCommand != "go test ./..." {
		t.Fatalf("CurrentCommand = %q; want go test ./...", info.CurrentCommand)
	}
	if info.CommandStartedAt == 0 {
		t.Fatalf("CommandStartedAt = 0; want unix timestamp")
	}
	if info.CommandEndedAt != 0 {
		t.Fatalf("CommandEndedAt = %d; want 0 while running", info.CommandEndedAt)
	}
	if info.CommandExitCode != nil {
		t.Fatalf("CommandExitCode = %v; want nil while running", *info.CommandExitCode)
	}

	if changed := s.PushOut(2, []byte("ok\n\x1b]133;D;0\x07")); !changed {
		t.Fatalf("PushOut(D) changed = false; want true")
	}
	info = s.Info()
	if info.TaskState != proto.TaskStateCompleted {
		t.Fatalf("TaskState after D;0 = %q; want completed", info.TaskState)
	}
	if info.CurrentCommand != "go test ./..." {
		t.Fatalf("CurrentCommand after finish = %q; want go test ./...", info.CurrentCommand)
	}
	if info.CommandEndedAt == 0 {
		t.Fatalf("CommandEndedAt = 0; want unix timestamp")
	}
	if info.CommandDurationMS < 0 {
		t.Fatalf("CommandDurationMS = %d; want non-negative", info.CommandDurationMS)
	}
	if info.CommandExitCode == nil || *info.CommandExitCode != 0 {
		t.Fatalf("CommandExitCode = %v; want 0", info.CommandExitCode)
	}
}

func TestOSC133CommandEndsResizeRepaintGrace(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	lastOutputAt := time.Now().Add(-3 * time.Hour).Unix()
	s.mu.Lock()
	s.meta.LastOutputAt = lastOutputAt
	s.mu.Unlock()

	s.UpdateSize(80, 24)
	s.PushOut(1, []byte("\x1b]133;C;go test ./...\x07"))

	info := s.Info()
	if info.LastOutputAt == lastOutputAt {
		t.Fatalf("LastOutputAt stayed at %d after OSC 133 C", lastOutputAt)
	}
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after OSC 133 C = %q; want running", info.TaskState)
	}
}

func TestPushOutDetectsWaitingInputAndLastOutput(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	before := time.Now().Unix()
	if changed := s.PushOut(1, []byte("Proceed? [y/N]")); !changed {
		t.Fatalf("PushOut(waiting prompt) changed = false; want true")
	}
	info := s.Info()
	if info.TaskState != proto.TaskStateWaitingInput {
		t.Fatalf("TaskState = %q; want waiting_input", info.TaskState)
	}
	if info.LastOutputAt < before {
		t.Fatalf("LastOutputAt = %d; want >= %d", info.LastOutputAt, before)
	}

	if changed := s.PushOut(2, []byte("\x1b]133;C;npm test\x07")); !changed {
		t.Fatalf("PushOut(C) changed = false; want true")
	}
	info = s.Info()
	if info.TaskState != proto.TaskStateRunning {
		t.Fatalf("TaskState after C = %q; want running", info.TaskState)
	}
	if info.CurrentCommand != "npm test" {
		t.Fatalf("CurrentCommand = %q; want npm test", info.CurrentCommand)
	}
}

func TestSubscribeIncludesTaskStateInMeta(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	s.PushOut(1, []byte("\x1b]133;C;codex\x07"))

	sub, _ := s.Subscribe(0, "", "")
	defer s.Unsubscribe(sub)

	f := readFrameForTest(t, sub)
	for f.Type != proto.TypeMeta {
		f = readFrameForTest(t, sub)
	}
	if f.Type != proto.TypeMeta {
		t.Fatalf("frame type = 0x%02x; want META", f.Type)
	}
	var meta proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &meta); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if meta.TaskState != proto.TaskStateRunning {
		t.Fatalf("meta.TaskState = %q; want running", meta.TaskState)
	}
	if meta.CurrentCommand != "codex" {
		t.Fatalf("meta.CurrentCommand = %q; want codex", meta.CurrentCommand)
	}
}

func TestSubscribeEmitsReplayProgress(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})
	first := []byte("first")
	second := make([]byte, replayProgressIntervalBytes)
	s.PushOut(1, first)
	s.PushOut(2, second)

	sub, _ := s.Subscribe(0, "", "")
	defer s.Unsubscribe(sub)

	start := readFrameForTest(t, sub)
	if start.Type != proto.TypeReplayProgress {
		t.Fatalf("first frame type = 0x%02x; want REPLAY_PROGRESS", start.Type)
	}
	startProgress := decodeProgressForTest(t, start)
	total := uint64(len(first) + len(second))
	if startProgress.Phase != proto.ReplayProgressStart || startProgress.Bytes != 0 || startProgress.TotalBytes != total {
		t.Fatalf("start progress = %+v; want phase=start bytes=0 total=%d", startProgress, total)
	}

	if got := readFrameForTest(t, sub); got.Type != proto.TypeOut {
		t.Fatalf("second frame type = 0x%02x; want OUT", got.Type)
	}
	if got := readFrameForTest(t, sub); got.Type != proto.TypeOut {
		t.Fatalf("third frame type = 0x%02x; want OUT", got.Type)
	}

	chunk := readFrameForTest(t, sub)
	if chunk.Type != proto.TypeReplayProgress {
		t.Fatalf("fourth frame type = 0x%02x; want REPLAY_PROGRESS", chunk.Type)
	}
	chunkProgress := decodeProgressForTest(t, chunk)
	if chunkProgress.Phase != proto.ReplayProgressChunk || chunkProgress.Bytes != total || chunkProgress.TotalBytes != total || chunkProgress.Seq != 2 {
		t.Fatalf("chunk progress = %+v; want phase=chunk bytes=%d total=%d seq=2", chunkProgress, total, total)
	}

	end := readFrameForTest(t, sub)
	if end.Type != proto.TypeReplayProgress {
		t.Fatalf("fifth frame type = 0x%02x; want REPLAY_PROGRESS", end.Type)
	}
	endProgress := decodeProgressForTest(t, end)
	if endProgress.Phase != proto.ReplayProgressEnd || endProgress.Bytes != total || endProgress.TotalBytes != total || endProgress.Seq != 2 {
		t.Fatalf("end progress = %+v; want phase=end bytes=%d total=%d seq=2", endProgress, total, total)
	}
}

func TestSubscribeAtLatestSeqDoesNotReplayHistory(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})
	s.PushOut(7, []byte("already rendered"))

	sub, replayToSeq := s.Subscribe(7, "", "")
	defer s.Unsubscribe(sub)
	if replayToSeq != 7 {
		t.Fatalf("replayToSeq = %d; want client cursor 7", replayToSeq)
	}

	start := readFrameForTest(t, sub)
	if start.Type != proto.TypeReplayProgress {
		t.Fatalf("first frame type = 0x%02x; want REPLAY_PROGRESS", start.Type)
	}
	end := readFrameForTest(t, sub)
	if end.Type != proto.TypeReplayProgress {
		t.Fatalf("second frame type = 0x%02x; want REPLAY_PROGRESS end, not historical OUT", end.Type)
	}
	progress := decodeProgressForTest(t, end)
	if progress.Phase != proto.ReplayProgressEnd || progress.TotalBytes != 0 || progress.Seq != 7 {
		t.Fatalf("end progress = %+v; want phase=end total=0 seq=7", progress)
	}
}

func TestSubscribeFromStartMarksTruncatedScrollback(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})
	large := make([]byte, scrollbackBytes/2+1)
	s.PushOut(1, large)
	s.PushOut(2, large)
	s.PushOut(3, large)
	if oldest := s.scroll.OldestSeq(); oldest <= 1 {
		t.Fatalf("oldest seq = %d; want scrollback truncated past seq 1", oldest)
	}

	sub, _ := s.Subscribe(0, "", "")
	defer s.Unsubscribe(sub)

	if got := readFrameForTest(t, sub); got.Type != proto.TypeReplayProgress {
		t.Fatalf("first frame type = 0x%02x; want REPLAY_PROGRESS", got.Type)
	}
	reset := readFrameForTest(t, sub)
	if reset.Type != proto.TypeOut {
		t.Fatalf("second frame type = 0x%02x; want OUT reset marker", reset.Type)
	}
	seq, data, err := proto.DecodeOut(reset.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if seq != 0 || string(data) != "\x1b[2J\x1b[H" {
		t.Fatalf("reset marker = seq %d data %q; want seq 0 clear/home", seq, data)
	}
}

func TestSubscribeTruncatedAltScreenReplayRestoresAltScreenMode(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})
	s.PushOut(1, []byte("\x1b[?1049h"))
	large := make([]byte, scrollbackBytes/2+1)
	s.PushOut(2, large)
	s.PushOut(3, large)
	s.PushOut(4, large)
	if oldest := s.scroll.OldestSeq(); oldest <= 1 {
		t.Fatalf("oldest seq = %d; want scrollback truncated past alt-screen enter", oldest)
	}

	sub, _ := s.Subscribe(0, "", "")
	defer s.Unsubscribe(sub)

	if got := readFrameForTest(t, sub); got.Type != proto.TypeReplayProgress {
		t.Fatalf("first frame type = 0x%02x; want REPLAY_PROGRESS", got.Type)
	}
	reset := readFrameForTest(t, sub)
	seq, data, err := proto.DecodeOut(reset.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if seq != 0 || string(data) != "\x1b[?1049h\x1b[2J\x1b[H" {
		t.Fatalf("reset marker = seq %d data %q; want seq 0 alt-screen clear/home", seq, data)
	}
}

func TestAltScreenTrackingHandlesSplitEscapeSequence(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})

	s.PushOut(1, []byte("\x1b[?"))
	s.PushOut(2, []byte("10"))
	s.PushOut(3, []byte("49h"))
	if !s.altScreen {
		t.Fatal("altScreen = false; want true after split ?1049h")
	}
	s.PushOut(4, []byte("\x1b[?1049l"))
	if s.altScreen {
		t.Fatal("altScreen = true; want false after ?1049l")
	}
}

func TestSubscribeManySmallChunksCoalescesIntoBatches(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})
	chunkCount := subscriberQueueDepth + 1000
	for i := 0; i < chunkCount; i++ {
		s.PushOut(uint64(i+1), []byte{'a'})
	}
	sub, replayToSeq := s.Subscribe(0, "", "")
	defer s.Unsubscribe(sub)

	select {
	case <-sub.Done():
		t.Fatal("Subscribe closed sub even though replay should now coalesce")
	default:
	}
	if replayToSeq != uint64(chunkCount) {
		t.Fatalf("replayToSeq = %d; want %d (every chunk replayed)", replayToSeq, chunkCount)
	}

	var (
		outBytes  int
		outFrames int
		sawEnd    bool
	)
	timeout := time.After(time.Second)
	for !sawEnd {
		select {
		case f := <-sub.Out():
			switch f.Type {
			case proto.TypeOut:
				_, data, err := proto.DecodeOut(f.Payload)
				if err != nil {
					t.Fatalf("decode OUT: %v", err)
				}
				outBytes += len(data)
				outFrames++
			case proto.TypeReplayProgress:
				p := decodeProgressForTest(t, f)
				if p.Phase == proto.ReplayProgressEnd {
					sawEnd = true
				}
			}
		case <-timeout:
			t.Fatalf("timed out waiting for replay end (got %d OUT frames, %d bytes)", outFrames, outBytes)
		}
	}
	if outBytes != chunkCount {
		t.Fatalf("replayed bytes = %d; want %d", outBytes, chunkCount)
	}
	// 16 KiB batches over 5096 bytes should land in well under chunkCount/subscriberQueueDepth frames.
	if outFrames >= chunkCount/4 {
		t.Fatalf("OUT frame count = %d; coalescing should have collapsed it to a small constant (chunkCount=%d)", outFrames, chunkCount)
	}
}

func readFrameForTest(t *testing.T, sub *Subscriber) proto.Frame {
	t.Helper()
	select {
	case f := <-sub.Out():
		return f
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for subscriber frame")
		return proto.Frame{}
	}
}

func decodeProgressForTest(t *testing.T, f proto.Frame) proto.ReplayProgressPayload {
	t.Helper()
	var p proto.ReplayProgressPayload
	if err := json.Unmarshal(f.Payload, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSubscribeAutoPromotesFirstSubscriberToDriver(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	sub, _ := s.Subscribe(0, "client-alpha", "alpha-host")
	defer s.Unsubscribe(sub)

	if !s.IsDriver(sub) {
		t.Fatal("first subscriber should be driver")
	}
	if got := s.DriverClientID(); got != "client-alpha" {
		t.Fatalf("driver client id = %q; want %q", got, "client-alpha")
	}
}

func TestSubscribeSecondSubscriberIsViewer(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	first, _ := s.Subscribe(0, "client-alpha", "alpha-host")
	defer s.Unsubscribe(first)
	second, _ := s.Subscribe(0, "client-beta", "beta-host")
	defer s.Unsubscribe(second)

	if !s.IsDriver(first) {
		t.Fatal("first subscriber should remain driver after second attaches")
	}
	if s.IsDriver(second) {
		t.Fatal("second subscriber should be viewer")
	}
}

// A WithoutAutoDrive subscriber (the desktop uplink's proxy fan-out for remote
// viewers) must never be auto-promoted to driver, even as the only subscriber.
// Otherwise an uplink stream restart (StreamStop→StreamRequest on an idle
// client reconnect) recreates the proxy sub and seizes the driver role as the
// placeholder "remote", clobbering the genuine remote claimer.
func TestSubscribeWithoutAutoDriveStaysViewer(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	sub, _ := s.Subscribe(0, "uplink:abc", "remote", WithoutAutoDrive())
	defer s.Unsubscribe(sub)

	if s.IsDriver(sub) {
		t.Fatal("WithoutAutoDrive subscriber must not be auto-promoted to driver")
	}
	if got := s.DriverClientID(); got != "" {
		t.Fatalf("driver client id = %q; want empty (no driver)", got)
	}
}

// An explicit ClaimDriver still promotes a WithoutAutoDrive subscriber — that
// is exactly how a remote attacher takes control end-to-end via the uplink.
func TestClaimDriverPromotesWithoutAutoDriveSubscriber(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	sub, _ := s.Subscribe(0, "uplink:abc", "remote", WithoutAutoDrive())
	defer s.Unsubscribe(sub)

	s.ClaimDriver(sub, "client-remote", "desktop-a")

	if !s.IsDriver(sub) {
		t.Fatal("ClaimDriver should promote even a WithoutAutoDrive subscriber")
	}
	if got := s.DriverClientID(); got != "client-remote" {
		t.Fatalf("driver client id = %q; want client-remote", got)
	}
}

func TestSubscribeReplacingSubscriberPreservesDriverAndLifecycle(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	firstLifecycle := make(chan struct{}, 1)
	lastLifecycle := make(chan struct{}, 1)
	var counts []int
	s.SetSubscriberLifecycle(
		func() { firstLifecycle <- struct{}{} },
		func() { lastLifecycle <- struct{}{} },
	)
	s.SetSubscriberCountHook(func(count int) { counts = append(counts, count) })

	first, _ := s.Subscribe(0, "peer:instance-a", "desktop-a", WithoutAutoDrive())
	drainInitialFrames(t, first)
	s.ClaimDriver(first, "instance-a", "desktop-a")
	if frame := readFrameForTest(t, first); frame.Type != proto.TypeMeta {
		t.Fatalf("claim frame type=0x%02x want META", frame.Type)
	}

	replacement, _ := s.Subscribe(
		0, "peer:instance-a", "desktop-a",
		WithoutAutoDrive(), ReplacingSubscriber(first),
	)
	defer s.Unsubscribe(replacement)
	drainInitialFrames(t, replacement)

	select {
	case <-first.Done():
	default:
		t.Fatal("replaced subscriber remained open")
	}
	if got := s.SubscriberCount(); got != 1 {
		t.Fatalf("subscriber count=%d want=1", got)
	}
	if !s.IsDriver(replacement) {
		t.Fatal("replacement did not inherit the driver lease")
	}
	if got := s.DriverClientID(); got != "instance-a" {
		t.Fatalf("driver client id=%q want preserved identity", got)
	}
	if len(counts) != 1 || counts[0] != 1 {
		t.Fatalf("subscriber count notifications=%v want [1]", counts)
	}
	select {
	case <-firstLifecycle:
	case <-time.After(time.Second):
		t.Fatal("first-subscriber lifecycle did not fire")
	}
	select {
	case <-lastLifecycle:
		t.Fatal("replacement triggered a false last-subscriber lifecycle")
	default:
	}

	s.Unsubscribe(replacement)
	select {
	case <-lastLifecycle:
	case <-time.After(time.Second):
		t.Fatal("final unsubscribe did not fire last-subscriber lifecycle")
	}
}

func TestClaimDriverTransfersAndBroadcastsMeta(t *testing.T) {
	id := uuid.New()
	s := New(id, proto.SessionInfo{Cols: 80, Rows: 24})

	first, _ := s.Subscribe(0, "client-alpha", "alpha-host")
	defer s.Unsubscribe(first)
	drainInitialFrames(t, first)

	second, _ := s.Subscribe(0, "client-beta", "beta-host")
	defer s.Unsubscribe(second)
	drainInitialFrames(t, second)

	s.ClaimDriver(second, "client-beta", "beta-host")

	if !s.IsDriver(second) {
		t.Fatal("second should now be driver after ClaimDriver")
	}
	if s.IsDriver(first) {
		t.Fatal("first should no longer be driver")
	}
	if got := s.DriverClientID(); got != "client-beta" {
		t.Fatalf("DriverClientID = %q; want client-beta", got)
	}

	for label, sub := range map[string]*Subscriber{"first": first, "second": second} {
		f := readFrameForTest(t, sub)
		if f.Type != proto.TypeMeta {
			t.Fatalf("%s: next frame type = 0x%02x; want META (0x05)", label, f.Type)
		}
		var meta proto.MetaPayload
		if err := json.Unmarshal(f.Payload, &meta); err != nil {
			t.Fatalf("%s: meta unmarshal: %v", label, err)
		}
		if meta.DriverClientID != "client-beta" {
			t.Fatalf("%s: meta.DriverClientID = %q; want client-beta", label, meta.DriverClientID)
		}
		if meta.Cols != 80 || meta.Rows != 24 {
			t.Fatalf("%s: meta.Cols/Rows = %dx%d; want 80x24", label, meta.Cols, meta.Rows)
		}
	}
}

// drainInitialFrames consumes the frames Subscribe enqueues for a new
// subscriber: REPLAY_PROGRESS start, REPLAY_PROGRESS end, and one snapshot
// META carrying the current driver_client_id and PTY cols/rows.
func drainInitialFrames(t *testing.T, sub *Subscriber) {
	t.Helper()
	for i := 0; i < 2; i++ {
		select {
		case f := <-sub.Out():
			if f.Type != proto.TypeReplayProgress {
				t.Fatalf("frame %d type = 0x%02x; want REPLAY_PROGRESS", i, f.Type)
			}
		case <-time.After(time.Second):
			t.Fatal("timeout draining replay progress")
		}
	}
	select {
	case f := <-sub.Out():
		if f.Type != proto.TypeMeta {
			t.Fatalf("3rd initial frame type = 0x%02x; want META snapshot", f.Type)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout draining snapshot META")
	}
}

func TestRemoveDriverSubscriberClearsAndBroadcasts(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	first, _ := s.Subscribe(0, "client-alpha", "alpha-host")
	drainInitialFrames(t, first)

	second, _ := s.Subscribe(0, "client-beta", "beta-host")
	defer s.Unsubscribe(second)
	drainInitialFrames(t, second)

	if !s.IsDriver(first) {
		t.Fatal("first should be driver before unsubscribe")
	}

	s.Unsubscribe(first)

	if s.IsDriver(first) {
		t.Fatal("driver flag should clear after unsubscribe")
	}
	if got := s.DriverClientID(); got != "" {
		t.Fatalf("DriverClientID after driver unsub = %q; want empty", got)
	}

	f := readFrameForTest(t, second)
	if f.Type != proto.TypeMeta {
		t.Fatalf("next frame type = 0x%02x; want META", f.Type)
	}
	var meta proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &meta); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if meta.DriverClientID != "" {
		t.Fatalf("meta.DriverClientID after driver unsub = %q; want empty", meta.DriverClientID)
	}
}

func TestUpdateMetaBroadcastsPreservesDriverState(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	sub, _ := s.Subscribe(0, "client-alpha", "alpha-host")
	defer s.Unsubscribe(sub)
	drainInitialFrames(t, sub) // 2 progress + 1 snapshot META

	// Trigger a cwd change (mimics watchCwd detecting `cd /tmp`).
	s.UpdateMeta(proto.MetaPayload{Cwd: "/tmp"})

	// Subscriber should receive a META frame with the new cwd AND the
	// existing driver_client_id/driver_client_name still set — otherwise
	// the client thinks "no driver" and renders the viewer overlay.
	f := readFrameForTest(t, sub)
	if f.Type != proto.TypeMeta {
		t.Fatalf("frame type = 0x%02x; want META", f.Type)
	}
	var m proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &m); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if m.Cwd != "/tmp" {
		t.Fatalf("meta.Cwd = %q; want /tmp", m.Cwd)
	}
	if m.DriverClientID != "client-alpha" {
		t.Fatalf("meta.DriverClientID = %q; want client-alpha (was clobbered by lite META)", m.DriverClientID)
	}
	if m.DriverClientName != "alpha-host" {
		t.Fatalf("meta.DriverClientName = %q; want alpha-host", m.DriverClientName)
	}
}

// BenchmarkFanoutHotPath measures the per-PushOut cost when several subscribers
// are draining quickly. The key win from the sync.Pool refactor is zero allocs
// on the snapshot slice; previously every call allocated len(s.subs)*8 bytes.
func BenchmarkFanoutHotPath(b *testing.B) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	const nSubs = 4
	subs := make([]*Subscriber, nSubs)
	for i := range subs {
		sub, _ := s.Subscribe(0, "", "")
		subs[i] = sub
		go func(out <-chan proto.Frame, done <-chan struct{}) {
			for {
				select {
				case <-out:
				case <-done:
					return
				}
			}
		}(sub.Out(), sub.Done())
	}

	payload := []byte("x")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s.PushOut(uint64(i+1), payload)
	}
}

func TestSubscriberCountHookFiresOnAttachAndDetach(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	var (
		mu   sync.Mutex
		seen []int
	)
	s.SetSubscriberCountHook(func(n int) {
		mu.Lock()
		seen = append(seen, n)
		mu.Unlock()
	})

	a, _ := s.Subscribe(0, "a", "ha")
	b, _ := s.Subscribe(0, "b", "hb")
	s.Unsubscribe(a)
	s.Unsubscribe(b)

	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	want := []int{1, 2, 1, 0}
	if len(seen) != len(want) {
		t.Fatalf("counts = %v; want %v", seen, want)
	}
	for i := range want {
		if seen[i] != want[i] {
			t.Fatalf("counts = %v; want %v", seen, want)
		}
	}
}

func TestMirrorSessionDoesNotSelfPromoteDriver(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	s.SetDriverFromUpstream(true)

	sub, _ := s.Subscribe(0, "client-remote", "remote-host")
	defer s.Unsubscribe(sub)

	if got := s.DriverClientID(); got != "" {
		t.Fatalf("mirror DriverClientID after first subscribe = %q; want empty (no self-promote)", got)
	}
	if s.IsDriver(sub) {
		t.Fatal("mirror must not auto-promote its first subscriber to driver")
	}
}

func TestMirrorSessionAdoptsUpstreamDriverFromUpdateMeta(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	s.SetDriverFromUpstream(true)

	sub, _ := s.Subscribe(0, "client-remote", "remote-host")
	defer s.Unsubscribe(sub)
	drainInitialFrames(t, sub)

	// Upstream desktop reports its local driver "owner-A".
	s.UpdateMeta(proto.MetaPayload{Cwd: "/work", DriverClientID: "owner-A", DriverClientName: "mac-mini"})

	if got := s.DriverClientID(); got != "owner-A" {
		t.Fatalf("mirror DriverClientID after UpdateMeta = %q; want owner-A", got)
	}
	f := readFrameForTest(t, sub)
	if f.Type != proto.TypeMeta {
		t.Fatalf("next frame type = 0x%02x; want META", f.Type)
	}
	var m proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &m); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if m.DriverClientID != "owner-A" || m.DriverClientName != "mac-mini" {
		t.Fatalf("broadcast META driver = %q/%q; want owner-A/mac-mini", m.DriverClientID, m.DriverClientName)
	}
}

func TestMirrorUpdateCwdTitlePreservesAdoptedDriver(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	s.SetDriverFromUpstream(true)
	sub, _ := s.Subscribe(0, "client-remote", "remote-host")
	defer s.Unsubscribe(sub)
	drainInitialFrames(t, sub)

	// Streamed META adopts the upstream driver.
	s.UpdateMeta(proto.MetaPayload{DriverClientID: "owner-A", DriverClientName: "mac-mini"})
	if got := s.DriverClientID(); got != "owner-A" {
		t.Fatalf("setup: driver after UpdateMeta = %q; want owner-A", got)
	}
	// drain the UpdateMeta broadcast
	_ = readFrameForTest(t, sub)

	// ANNOUNCE-driven cwd/title update (no driver) must NOT clobber the driver.
	s.UpdateCwdTitle("/work", "/bin/zsh")

	if got := s.DriverClientID(); got != "owner-A" {
		t.Fatalf("UpdateCwdTitle clobbered driver: %q; want owner-A", got)
	}
	f := readFrameForTest(t, sub)
	if f.Type != proto.TypeMeta {
		t.Fatalf("next frame type = 0x%02x; want META", f.Type)
	}
	var m proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &m); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if m.DriverClientID != "owner-A" {
		t.Fatalf("UpdateCwdTitle broadcast driver = %q; want owner-A (preserved)", m.DriverClientID)
	}
	if m.Cwd != "/work" {
		t.Fatalf("UpdateCwdTitle cwd = %q; want /work", m.Cwd)
	}
}

func TestCompareAndSwapTitleDoesNotOverwriteNewerTitle(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Title: "observed"})
	s.UpdateCwdTitle("", "newer OSC title")

	if swapped := s.CompareAndSwapTitle("observed", "derived title"); swapped {
		t.Fatal("stale compare-and-swap unexpectedly replaced the newer title")
	}
	if got := s.Info().Title; got != "newer OSC title" {
		t.Fatalf("Title = %q, want newer OSC title", got)
	}
}

func TestMirrorLateSubscriberSeesAdoptedUpstreamDriver(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})
	s.SetDriverFromUpstream(true)
	s.UpdateMeta(proto.MetaPayload{DriverClientID: "owner-A", DriverClientName: "mac-mini"})

	sub, _ := s.Subscribe(0, "client-remote", "remote-host")
	defer s.Unsubscribe(sub)

	f := readFrameForTest(t, sub)
	for f.Type != proto.TypeMeta {
		f = readFrameForTest(t, sub)
	}
	var m proto.MetaPayload
	if err := json.Unmarshal(f.Payload, &m); err != nil {
		t.Fatalf("meta unmarshal: %v", err)
	}
	if m.DriverClientID != "owner-A" {
		t.Fatalf("late subscriber snapshot driver = %q; want owner-A", m.DriverClientID)
	}
}

func TestPushOut_AssignsTypeOnNonShellCommand(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	if got := s.Info().Type; got != SessionTypeShell {
		t.Fatalf("initial Type: got %q want %q", got, SessionTypeShell)
	}
	// OSC 133 C; claude --help
	s.PushOut(1, []byte("\x1b]133;C;claude --help\x07"))
	if got := s.Info().Type; got != SessionTypeAI {
		t.Fatalf("after claude: Type got %q want %q", got, SessionTypeAI)
	}
}

func TestPushOut_NonAITypeStickyAfterShellCommand(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("\x1b]133;C;npm test\x07"))
	if got := s.Info().Type; got != SessionTypeTest {
		t.Fatalf("post-test: %q", got)
	}
	// "D;0" closes the running command, then a new C runs "ls".
	s.PushOut(2, []byte("\x1b]133;D;0\x07"))
	s.PushOut(3, []byte("\x1b]133;C;ls -la\x07"))
	if got := s.Info().Type; got != SessionTypeTest {
		t.Fatalf("after ls: Type got %q want %q (sticky non-shell)", got, SessionTypeTest)
	}
}

func TestPushOut_AIDowngradesToShellAfterFinishedThenShellCommand(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("\x1b]133;C;codex resume 019faea7-292e-7ad3-a408-4faf2bb8a848\x07"))
	if got := s.Info().Type; got != SessionTypeAI {
		t.Fatalf("post-codex: %q", got)
	}
	s.PushOut(2, []byte("\x1b]133;D;0\x07"))
	s.PushOut(3, []byte("\x1b]133;C;ls -G\x07"))
	info := s.Info()
	if info.Type != SessionTypeShell {
		t.Fatalf("after ls: Type got %q want %q", info.Type, SessionTypeShell)
	}
	if info.CurrentCommand != "ls -G" {
		t.Fatalf("CurrentCommand got %q want ls -G", info.CurrentCommand)
	}
}

func TestPushOut_AIRemainsStickyUntilAICommandFinishes(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("\x1b]133;C;codex\x07"))
	if got := s.Info().Type; got != SessionTypeAI {
		t.Fatalf("post-codex: %q", got)
	}
	s.PushOut(2, []byte("\x1b]133;C;ls -G\x07"))
	if got := s.Info().Type; got != SessionTypeAI {
		t.Fatalf("after ls without D: Type got %q want %q", got, SessionTypeAI)
	}
}

func TestPushOut_TypeChangesBetweenTwoNonShells(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("\x1b]133;C;claude\x07"))
	s.PushOut(2, []byte("\x1b]133;D;0\x07"))
	s.PushOut(3, []byte("\x1b]133;C;npm test\x07"))
	if got := s.Info().Type; got != SessionTypeTest {
		t.Fatalf("after npm test: Type got %q want %q", got, SessionTypeTest)
	}
}

func TestPushOut_DEventCapturesSummary(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})

	// 1. Start a command.
	if !s.PushOut(1, []byte("\x1b]133;C;go test ./...\x07")) {
		t.Fatal("first PushOut returned false")
	}
	// 2. Stream some output including a line that should match the error regex.
	// Plain output doesn't change advertised meta, so the return value isn't
	// asserted here — we only need the bytes recorded in scrollback.
	s.PushOut(2, []byte("=== RUN   TestX\nerror: bad thing\nFAIL\n"))
	// 3. End with a non-zero exit code.
	if !s.PushOut(3, []byte("\x1b]133;D;1\x07")) {
		t.Fatal("D PushOut returned false")
	}

	info := s.Info()
	if info.Summary == nil {
		t.Fatal("expected non-nil Summary after D event")
	}
	if info.Summary.CapturedAt == 0 {
		t.Errorf("CapturedAt is zero")
	}
	if len(info.Summary.ErrorLines) == 0 {
		t.Fatalf("expected ErrorLines, got %#v", info.Summary)
	}
	joined := strings.Join(info.Summary.ErrorLines, "|")
	if !strings.Contains(joined, "error: bad thing") {
		t.Errorf("ErrorLines missing entry: %v", info.Summary.ErrorLines)
	}
	if !strings.Contains(joined, "FAIL") {
		t.Errorf("ErrorLines missing FAIL: %v", info.Summary.ErrorLines)
	}
	if !strings.Contains(info.Summary.RecentOutput, "error: bad thing") {
		t.Errorf("RecentOutput missing line: %q", info.Summary.RecentOutput)
	}
}

func TestSubscriberCount(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cols: 80, Rows: 24})

	if got := s.SubscriberCount(); got != 0 {
		t.Fatalf("SubscriberCount() = %d; want 0 initially", got)
	}

	sub, _ := s.Subscribe(0, "", "")
	if got := s.SubscriberCount(); got != 1 {
		t.Fatalf("SubscriberCount() = %d; want 1 after subscribe", got)
	}

	s.Unsubscribe(sub)
	if got := s.SubscriberCount(); got != 0 {
		t.Fatalf("SubscriberCount() = %d; want 0 after unsubscribe", got)
	}
}

func TestPushOut_DEventOnSuccess_NoErrorLines(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("\x1b]133;C;echo ok\x07"))
	s.PushOut(2, []byte("ok\nerror: this should NOT be extracted on success\n"))
	s.PushOut(3, []byte("\x1b]133;D;0\x07"))

	info := s.Info()
	if info.Summary == nil {
		t.Fatal("expected non-nil Summary even on success")
	}
	if len(info.Summary.ErrorLines) != 0 {
		t.Fatalf("ErrorLines should be empty on success, got %v", info.Summary.ErrorLines)
	}
}

func TestPushOut_OSC2_UpdatesTitleAndBroadcastsMeta(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	changed := s.PushOut(1, []byte("hi\x1b]2;Remove token auth from relay login\x07more"))
	if !changed {
		t.Fatalf("PushOut should return changed=true when title changes")
	}
	if got := s.Info().Title; got != "Remove token auth from relay login" {
		t.Fatalf("Title = %q, want %q", got, "Remove token auth from relay login")
	}
}

func TestPushOut_OSC2_NoChangeDoesNotBroadcast(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	_ = s.PushOut(1, []byte("\x1b]2;foo\x07"))
	changed := s.PushOut(2, []byte("\x1b]2;foo\x07"))
	if changed {
		t.Fatalf("repeating same title should not trigger meta change")
	}
}

func TestPushOut_OSC2_SplitAcrossAppend(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	_ = s.PushOut(1, []byte("\x1b]2;Remove tok"))
	if got := s.Info().Title; got != "" {
		t.Fatalf("title should be empty mid-sequence, got %q", got)
	}
	_ = s.PushOut(2, []byte("en auth\x07"))
	if got := s.Info().Title; got != "Remove token auth" {
		t.Fatalf("Title = %q, want %q", got, "Remove token auth")
	}
}

func TestPushOut_OSC2_AlongsideOSC133(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	mixed := []byte("\x1b]133;C;npm test\x07hi\x1b]2;Run tests\x07")
	_ = s.PushOut(1, mixed)
	info := s.Info()
	if info.Title != "Run tests" {
		t.Fatalf("Title = %q, want %q", info.Title, "Run tests")
	}
	if info.CurrentCommand != "npm test" {
		t.Fatalf("CurrentCommand = %q, want %q", info.CurrentCommand, "npm test")
	}
}

func TestPushOut_OSC2_CodexCwdTitleDoesNotOverwriteResolvedUserTitle(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/Users/attson/code"})
	_ = s.PushOut(1, []byte("\x1b]133;C;codex\x07"))
	s.UpdateCwdTitle("", "你在做什么呢")

	changed := s.PushOut(2, []byte("\x1b]2;code\x07"))
	if changed {
		t.Fatalf("codex cwd OSC title should not report a title change")
	}
	if got := s.Info().Title; got != "你在做什么呢" {
		t.Fatalf("Title = %q, want resolved codex user title", got)
	}
}

func TestPushOut_OSC2_CodexExecutableTitleDoesNotOverwriteResolvedUserTitle(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/Users/attson/code"})
	_ = s.PushOut(1, []byte("\x1b]133;C;codex resume 019faea7-292e-7ad3-a408-4faf2bb8a848\x07"))
	s.UpdateCwdTitle("", "当前会话id是多少")

	changed := s.PushOut(2, []byte("\x1b]2;codex\x07"))
	if changed {
		t.Fatalf("codex executable OSC title should not report a title change")
	}
	if got := s.Info().Title; got != "当前会话id是多少" {
		t.Fatalf("Title = %q, want resolved codex user title", got)
	}
}

func TestPushOut_OSC2_CodexAnimationOnlyTitleChangeDoesNotBroadcast(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	_ = s.PushOut(1, []byte("\x1b]133;C;codex\x07"))
	_ = s.PushOut(2, []byte("\x1b]2;⠋ codex\x07"))

	changed := s.PushOut(3, []byte("\x1b]2;⠙ codex\x07"))
	if changed {
		t.Fatalf("codex animation-only OSC title change should not report a metadata change")
	}
	if got := s.Info().Title; got != "⠋ codex" {
		t.Fatalf("Title = %q, want the first animation frame to remain stable", got)
	}

	changed = s.PushOut(4, []byte("\x1b]2;Implement relay traffic fix\x07"))
	if !changed {
		t.Fatalf("meaningful codex OSC title change should still report changed=true")
	}
	if got := s.Info().Title; got != "Implement relay traffic fix" {
		t.Fatalf("Title = %q, want meaningful codex title", got)
	}
}

func TestPushOut_OSC2_ClaudeTitleStillUpdatesAfterExistingTitle(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/Users/attson/code"})
	_ = s.PushOut(1, []byte("\x1b]133;C;claude\x07"))
	s.UpdateCwdTitle("", "Old Claude Title")

	changed := s.PushOut(2, []byte("\x1b]2;New Claude Title\x07"))
	if !changed {
		t.Fatalf("claude OSC title change should still report changed=true")
	}
	if got := s.Info().Title; got != "New Claude Title" {
		t.Fatalf("Title = %q, want new claude OSC title", got)
	}
}

func TestSession_OnAIClassified_FiresOnFirstTransition(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/x"})
	defer s.Close()

	type fire struct {
		cmd string
		cwd string
	}
	fires := make([]fire, 0, 4)
	s.SetOnAIClassified(func(commandLine, cwd string) {
		fires = append(fires, fire{commandLine, cwd})
	})

	_ = s.PushOut(1, []byte("\x1b]133;A\x07"))
	_ = s.PushOut(2, []byte("\x1b]133;C;claude --resume abc\x07"))

	if len(fires) != 1 {
		t.Fatalf("expected 1 fire, got %d", len(fires))
	}
	if fires[0].cmd != "claude --resume abc" {
		t.Fatalf("cmd = %q", fires[0].cmd)
	}
	if fires[0].cwd != "/x" {
		t.Fatalf("cwd = %q", fires[0].cwd)
	}
}

func TestSession_OnAIClassified_FiresForEveryTopLevelAICommand(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/y"})
	defer s.Close()

	var commands []string
	s.SetOnAIClassified(func(command, _ string) { commands = append(commands, command) })

	_ = s.PushOut(1, []byte("\x1b]133;C;claude\x07"))
	_ = s.PushOut(2, []byte("\x1b]133;D;0\x07"))
	_ = s.PushOut(3, []byte("\x1b]133;C;codex\x07"))
	_ = s.PushOut(4, []byte("\x1b]133;D;0\x07"))
	_ = s.PushOut(5, []byte("\x1b]133;C;codex resume sid-b\x07"))

	want := []string{"claude", "codex", "codex resume sid-b"}
	if !reflect.DeepEqual(commands, want) {
		t.Fatalf("AI command callbacks = %v, want %v", commands, want)
	}
}

func TestSession_OnAIClassified_DoesNotFireOnShellCommands(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{Cwd: "/z"})
	defer s.Close()

	fires := 0
	s.SetOnAIClassified(func(_, _ string) { fires++ })

	_ = s.PushOut(1, []byte("\x1b]133;C;ls -la\x07"))
	_ = s.PushOut(2, []byte("\x1b]133;C;cd /tmp\x07"))

	if fires != 0 {
		t.Fatalf("expected 0 fires for shell commands, got %d", fires)
	}
}

func TestSession_OnCommandSubmitted_FiresOnlyForOSC133CommandBoundary(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	defer s.Close()

	var commands []string
	s.SetOnCommandSubmitted(func(command string) { commands = append(commands, command) })

	_ = s.PushOut(1, []byte("draft text\x1b]133;A\x07"))
	_ = s.PushOut(2, []byte("\x1b]133;C;printf 'one\\ntwo'\x07output"))
	_ = s.PushOut(3, []byte("\x1b]133;D;0\x07"))
	_ = s.PushOut(4, []byte("plain output"))
	_ = s.PushOut(5, []byte("\x1b]133;C;   \x07"))
	_ = s.PushOut(6, []byte("\x1b]133;C;printf 'one\\ntwo'\x07"))

	want := []string{"printf 'one\\ntwo'", "printf 'one\\ntwo'"}
	if !reflect.DeepEqual(commands, want) {
		t.Fatalf("submitted command callbacks = %q, want %q", commands, want)
	}
}

func TestSession_OnCommandSubmitted_PrefersRawInputWithoutChangingExpandedCommand(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	defer s.Close()

	var commands []string
	s.SetOnCommandSubmitted(func(command string) { commands = append(commands, command) })

	// zsh reports the line as typed in I and the alias-expanded command in C.
	// History must keep the former, while classification/recovery metadata keeps
	// the latter so flags and executable detection remain complete.
	_ = s.PushOut(1, []byte("\x1b]133;I;ls\x07\x1b]133;C;ls --color=tty\x07"))

	if want := []string{"ls"}; !reflect.DeepEqual(commands, want) {
		t.Fatalf("submitted command callbacks = %q, want %q", commands, want)
	}
	if got := s.Info().CurrentCommand; got != "ls --color=tty" {
		t.Fatalf("CurrentCommand = %q, want expanded command", got)
	}
}

func TestSession_OnCommandSubmitted_RawInputSupportsSplitMarkersAndLegacyFallback(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	defer s.Close()

	var commands []string
	s.SetOnCommandSubmitted(func(command string) { commands = append(commands, command) })

	_ = s.PushOut(1, []byte("\x1b]133;I;git sta"))
	_ = s.PushOut(2, []byte("tus\x07\x1b]133;C;git status\x07"))
	// Older integrations emit only C; those commands must still be recorded.
	_ = s.PushOut(3, []byte("\x1b]133;C;go test ./...\x07"))

	if want := []string{"git status", "go test ./..."}; !reflect.DeepEqual(commands, want) {
		t.Fatalf("submitted command callbacks = %q, want %q", commands, want)
	}
}

func TestSession_OnTaskStateChange_FiresOnTransitions(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	var transitions []struct{ Prev, Next string }
	var mu sync.Mutex
	s.SetOnTaskStateChange(func(_ uuid.UUID, prev, next string, _ TaskMeta) {
		mu.Lock()
		defer mu.Unlock()
		transitions = append(transitions, struct{ Prev, Next string }{prev, next})
	})

	// Simulate running → completed via OSC 133 D
	prompt := "$ "
	s.PushOut(1, []byte(prompt+"\x1b]133;A\x07command\x1b]133;C\x07output\x1b]133;D;0\x07"))

	mu.Lock()
	defer mu.Unlock()
	found := false
	for _, tr := range transitions {
		if tr.Next == proto.TaskStateCompleted {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected a completed transition; saw %+v", transitions)
	}
}

// TestSession_OnTaskStateChange_HeldLockContract documents (and guards) the
// fact that the onTaskStateChange callback runs while s.mu is held. A caller
// that calls a lock-taking method like s.Info() / s.TailOutput() directly in
// the callback deadlocks the session goroutine — which froze the PTY input
// pump in the field (terminal appeared frozen after a command finished). This
// test proves the lock is held by showing that an Info() call issued from
// inside the callback cannot complete until the callback returns (and the
// lock is released). Callers must defer such calls to a goroutine.
func TestSession_OnTaskStateChange_HeldLockContract(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	infoDone := make(chan struct{})
	callbackReturned := make(chan struct{})
	s.SetOnTaskStateChange(func(_ uuid.UUID, _, next string, _ TaskMeta) {
		if next != proto.TaskStateCompleted {
			return
		}
		// Issue a lock-taking call from a goroutine; it must block until the
		// callback returns and s.mu is released.
		go func() {
			_ = s.Info()
			close(infoDone)
		}()
		// Give the goroutine a chance to run and (correctly) block on s.mu.
		select {
		case <-infoDone:
			t.Errorf("s.Info() completed while callback held s.mu — lock not held, contract broken")
		case <-time.After(50 * time.Millisecond):
			// Expected: Info() is still blocked on s.mu.
		}
		close(callbackReturned)
	})

	s.PushOut(1, []byte("$ \x1b]133;A\x07c\x1b]133;C\x07o\x1b]133;D;0\x07"))

	<-callbackReturned
	select {
	case <-infoDone:
		// Info() unblocked once the callback returned and the lock released.
	case <-time.After(time.Second):
		t.Fatal("s.Info() never completed after callback returned — deadlock")
	}
}

func TestSession_OnTaskStateChange_FiresOnWaiting(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	fired := make(chan struct{}, 1)
	s.SetOnTaskStateChange(func(_ uuid.UUID, prev, next string, _ TaskMeta) {
		if next == proto.TaskStateWaitingInput {
			select {
			case fired <- struct{}{}:
			default:
			}
		}
	})
	// Feed bytes that look like a "do you want? (y/N)" prompt.
	s.PushOut(1, []byte("Continue? (y/N) "))
	select {
	case <-fired:
	case <-time.After(time.Second):
		t.Fatalf("expected WaitingInput transition")
	}
}

func TestSession_TailOutput(t *testing.T) {
	s := New(uuid.New(), proto.SessionInfo{})
	s.PushOut(1, []byte("line one\n"))
	s.PushOut(2, []byte("line two\n"))
	// Buffer content is "line one\nline two\n"; the last 5 bytes are " two\n".
	got := string(s.TailOutput(5))
	if got != " two\n" {
		t.Fatalf("TailOutput(5) = %q, want %q", got, " two\n")
	}
	all := string(s.TailOutput(1000))
	if all != "line one\nline two\n" {
		t.Fatalf("TailOutput(1000) = %q, want full buffer", all)
	}
}
