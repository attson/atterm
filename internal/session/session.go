// Package session is the relay-side authoritative model for a live PTY session.
//
// One Session per live agent connection: it holds the scrollback ring, the
// metadata snapshot, the fan-out subscriber set, and the inbound channel that
// carries client-side IN/RESIZE frames back to the agent.
package session

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/attson/atterm/internal/logging"
	"github.com/attson/atterm/internal/proto"
	"github.com/attson/atterm/internal/ringbuf"
	"github.com/google/uuid"
)

// listActivityNotifyInterval bounds full session-list snapshot refreshes while
// a PTY emits output continuously, so terminal output does not turn the
// metadata path into a hot loop. The frontend no longer has a freshness
// window of its own — its live indicator reads task_state directly — so this
// interval only governs refresh cadence, not whether a row reads as live.
const listActivityNotifyInterval = 3 * time.Second

const (
	subscriberQueueDepth        = 4096
	scrollbackBytes             = 4 * 1024 * 1024
	inboundQueueDepth           = 64
	replayProgressIntervalBytes = 64 * 1024
	// Replay coalesces consecutive small chunks into one OUT frame up to this
	// many bytes so the subscriber outbox can't be exhausted by chunk count.
	// At 16 KiB, a full 4 MiB scrollback replays in at most 256 OUT frames —
	// well below subscriberQueueDepth — regardless of original chunk granularity.
	replayCoalesceTargetBytes = 16 * 1024
	// replayTailCapBytes bounds what an attach replays, independent of how much
	// scrollback the ring holds.
	//
	// The client keeps 20000 lines and discards the rest as it parses, so a
	// larger replay is work it does only to throw the result away — and that
	// wasted work is what pushes a slow consumer past its queue depth, gets it
	// dropped by the fan-out, and starts the reconnect-and-replay-again loop.
	// 512 KiB is roughly those 20000 lines of ordinary output, so nothing the
	// client could have kept is lost.
	replayTailCapBytes = 512 * 1024
	// resyncTailBytes is how much recent output a client gets when it falls too
	// far behind to keep its place in the stream.
	resyncTailBytes = 64 * 1024
	// resyncLogInterval throttles the resync log line. Under a flood a client
	// can overflow many times a second, and a line each would bury the log.
	resyncLogInterval = 5 * time.Second
)

// Session is the relay-side state for one PTY.
type Session struct {
	ID          uuid.UUID
	StartedAt   time.Time
	OwnerUserID string // ULID; empty for legacy/non-account paths

	mu        sync.RWMutex
	meta      proto.SessionInfo
	closed    bool
	subs      map[*Subscriber]struct{}
	scroll    *ringbuf.Buffer
	inbound   chan proto.Frame // bounded; client -> agent
	altScreen bool
	termTail  []byte
	osc133Buf []byte
	// pendingRawCommand is the user-typed command reported by Atterm's private
	// OSC 133;I marker. The following standard C marker remains authoritative
	// for classification and recovery because shells may expand aliases there.
	pendingRawCommand string
	// contentOpaque is the E2EE bypass flag. When set, PushOut treats the
	// session's OUT bytes as opaque ciphertext and skips OSC 133 parsing /
	// Summary accumulation. Set by uplink_conn the first time it sees the
	// e2eecrypto cipher_id prefix on an inbound chunk. See MarkContentOpaque.
	contentOpaque bool
	// Compressed output is an independent opaque stream; metadata, driver and
	// permissions still belong to this one session. Allocate its ring on demand.
	compressedScroll           *ringbuf.Buffer
	outputCompressionSupported bool
	outputLifecycle            [2]struct{ first, last func() }
	// oscTitleBuf retains the tail of any unfinished OSC 0/1/2 (icon/window
	// title) sequence so a terminator that lands on an Append boundary still
	// parses. Independent from osc133Buf to keep the two parsers from
	// tripping each other.
	oscTitleBuf []byte
	cmdStarted  time.Time

	// Silence-detection heuristic state. silenceTimer is armed by
	// rescheduleSilenceTimerLocked whenever the session is in running + alt
	// screen; on fire onSilenceFired re-checks guards and flips to
	// waiting_input. waitingFromSilence remembers that the current
	// waiting_input came from this heuristic (so output arriving while in
	// waiting_input restores running only for us, never undoing a
	// looksLikeWaitingInput match). silenceThresholdMS and silenceDetectEnabled
	// are populated from env at New() and cached per session so tests can
	// inject short thresholds via t.Setenv.
	silenceTimer       *time.Timer
	waitingFromSilence bool
	// hookDriven latches once an AI client's hook has reported state for this
	// session. From then on the silence heuristic is off for good (see
	// rescheduleSilenceTimerLocked): the client tells us when a turn starts and
	// ends, so inferring it from output gaps can only add noise. Cleared when
	// the AI command exits (OSC 133 D) and the session goes back to being a
	// plain shell.
	hookDriven           bool
	silenceThresholdMS   int64
	silenceDetectEnabled bool

	// silenceRestoreBytes accumulates len(data) seen on OUT while we are in
	// heuristic waiting_input. One threshold-sized burst only establishes a
	// candidate; a second burst in a later activity window restores running.
	// This keeps both tiny cursor blinks and one large full-screen repaint from
	// flipping an idle TUI back to running. Reset on any non-restore state
	// transition (Close, resize, OSC 133, hook or external UpdateMeta).
	//
	// silenceRestoreStartedMono bounds that accumulator to the same
	// silenceActivityBurstWindow the running-side accumulator uses. Without
	// the window the counter never decays, so an endless drip of blink-sized
	// redraws sums its way past the threshold no matter how slow it is —
	// restoring running, which the silence timer then flips straight back.
	silenceRestoreBytes         int64
	silenceRestoreStartedMono   time.Time
	silenceRestoreCandidateMono time.Time
	silenceRestoreByteThreshold int64
	silenceActivityBytes        int64
	silenceActivityStartedMono  time.Time

	// lastResizeMono stamps the monotonic time of the last valid UpdateSize
	// call, including a same-size forced repair. PTY resize → SIGWINCH → TUIs
	// (claude, codex, vim, htop, …) repaint the entire screen, which can
	// be several KB of OUT in the next instant. Without a grace window
	// those repaint bytes blow past silenceRestoreByteThreshold and
	// (incorrectly) restore running — so collapsing/expanding the desktop
	// sidebar visibly knocks idle AI sessions back to the running spinner.
	// Output arriving within silenceResizeGraceMS of a size change does
	// not count toward the restore accumulator.
	lastResizeMono       time.Time
	silenceResizeGraceMS int64

	// lastOutputMono is a monotonic wall-clock stamp of the last meaningful
	// output for silence detection. LastOutputAt records display activity too,
	// except for output inside the resize grace window; this field additionally
	// ignores isolated tiny TUI redraws so idle Codex/Claude prompts can settle.
	// It uses monotonic time because LastOutputAt is unix-seconds, which
	// silently rounds sub-second silenceThresholdMS values up to the next
	// integer-second boundary.
	lastOutputMono time.Time

	// Bookkeeping for the resync path: how many times a client has been shed
	// and restarted, and when that was last reported, so a flood cannot bury
	// the log in one line per overflow.
	resyncCount      uint64
	lastResyncLogged time.Time

	// lastListActivityNotify throttles session-list refreshes driven by meaningful
	// output. Resize-repaint OUT is excluded together with LastOutputAt; pushing a
	// full LIST_RESP for every other chunk would turn metadata into a hot path.
	// The first eligible chunk notifies immediately, then at most once per
	// interval while output continues. Uses monotonic time via time.Time.
	lastListActivityNotify     time.Time
	listActivityNotifyDisabled bool

	// driverSubscriber is the only subscriber whose IN/RESIZE/PASTE_IMAGE
	// frames are forwarded to the PTY. Nil means no driver is currently
	// assigned. driverClientID is the end-to-end client_id broadcast in META
	// so clients can recognize themselves; driverClientName is the
	// human-readable hostname shown in the viewer overlay.
	driverSubscriber *Subscriber
	driverClientID   string
	driverClientName string

	// driverFromUpstream marks a MIRROR session: its driver is dictated by the
	// upstream META forwarded over the uplink (the real PTY driver on the host
	// relay), not by its own first subscriber. Local sessions leave this false
	// and keep first-subscriber-wins + commit #4's solo behavior.
	driverFromUpstream bool

	// Optional lifecycle hooks. Used by mirror sessions (Phase 1.5 lazy
	// uplink) so the relay can ask the upstream host to start/stop a stream
	// only when there's at least one local subscriber.
	onFirstSubscribe  func()
	onLastUnsubscribe func()

	// onSubscriberCount, if set, fires with the new subscriber count whenever
	// a subscriber is added or removed. Used by mirror sessions to report the
	// remote viewer count downstream. Fired synchronously after the lock is
	// released (to preserve count ordering); the hook must not block.
	onSubscriberCount func(int)

	// onMetaChanged, if set, fires after any spontaneous state change that
	// originates inside Session (not in response to an inbound frame the
	// caller already follows up with NotifyChange). The silence heuristic
	// uses this so its async timer-driven waiting_input transitions reach
	// the session-list subscribers. The hook runs OUTSIDE the lock.
	onMetaChanged func()
	// onActivityChanged, if set, receives throttled output-only activity. It is
	// separate from onMetaChanged so a registry can merge activity globally
	// without delaying task-state, title, cwd, or command changes.
	onActivityChanged func()

	// onInput, if set, fires after a TypeIn frame is accepted into the
	// inbound queue. It runs outside s.mu so callers may inspect the session
	// or start asynchronous work without deadlocking the PTY path.
	onInput func()

	// onAIClassified fires for every top-level AI command observed by
	// applyOSC133Locked, even when the sticky session type is already ai.
	// Receives the OSC 133;C command line payload (stripped of "C;") and the
	// session's current cwd at fire time. Desktop uses it to spawn the AI
	// sid sniffer for fresh sessions (restored sessions get sniff via
	// NewSession's req.AIKind path).
	onAIClassified func(commandLine, cwd string)

	// onCommandSubmitted fires for every non-empty OSC 133 C command boundary,
	// preferring a preceding private I marker when the shell can report the
	// command exactly as the user typed it.
	// It runs while s.mu is held, so callers must stay non-blocking and must not
	// call back into Session methods.
	onCommandSubmitted func(commandLine string)
	// onEchoConfirmedInput is enabled only for SSH sessions. Its tracker sees
	// accepted IN and PTY OUT under s.mu and emits a line only after the remote
	// terminal echoed every visible glyph.
	onEchoConfirmedInput func(commandLine string)
	echoInput            echoConfirmedInputTracker

	// aiCommandFinished records the exact boundary where an AI CLI command has
	// emitted OSC 133;D. If the next OSC 133;C is a plain shell command, the
	// session can safely leave the sticky ai type without treating AI-internal
	// input as a shell command.
	aiCommandFinished bool

	// onFirstPrompt fires once on the first OSC 133;A/B prompt marker — i.e.
	// the shell has drawn its first prompt and is ready to accept input.
	// Desktop uses it to inject a resume command into a restored AI pane.
	// Runs while s.mu is held — keep it non-blocking.
	onFirstPrompt    func()
	firstPromptFired bool

	// onTaskStateChange fires once per task-state transition observed within
	// the session. The callback runs while the session mutex is held —
	// implementers must NOT call back into Session methods that take s.mu.
	onTaskStateChange func(sid uuid.UUID, prev, next string, meta TaskMeta)
}

// TaskMeta carries the fields the OnTaskStateChange caller needs that
// are NOT already in proto.SessionInfo. Right now this is just enough
// for the desktop dispatcher to render Feishu cards. Add fields as
// new use cases need them.
type TaskMeta struct {
	ExitCode   int
	ElapsedMS  int
	Label      string
	SealedBody []byte
	// RecentOutput is the command's tail output, already ANSI-stripped and
	// line-limited by computeSummary (the same summary clients render).
	// Empty for non-D transitions and for content-opaque (E2EE) sessions.
	RecentOutput string
}

// Subscriber is a client connection's outbox.
type Subscriber struct {
	out        chan proto.Frame
	closed     chan struct{}
	once       sync.Once
	clientID   string // end-to-end ID echoed in META.driver_client_id when this sub is driver
	clientName string // human-readable name (hostname) echoed in META.driver_client_name
	// noAutoDrive, when set, keeps Subscribe from auto-promoting this subscriber
	// to driver when the session has no driver. Set for the desktop uplink's
	// proxy subscriber, which fans out to remote viewers: a remote becomes
	// driver only via an explicit CLAIM_DRIVER, never because the uplink
	// (re)subscribed. ClaimDriver still promotes it.
	noAutoDrive bool
	// replaces is an existing subscriber that this subscriber atomically
	// supersedes after replay catch-up. It is used by authenticated route
	// handover so subscriber lifecycle never passes through zero.
	replaces             *Subscriber
	compressedOutput     bool
	preserveOutputFrames bool
}

// SubscribeOption configures a subscription created by Subscribe.
type SubscribeOption func(*Subscriber)

// WithCompressedOutput selects the opaque compressed stream after capability
// negotiation with the publisher. It does not create another driver lease.
func WithCompressedOutput() SubscribeOption {
	return func(sub *Subscriber) { sub.compressedOutput = true }
}

// PreserveOutputFrames keeps original sequence boundaries for forwarding
// routes. Independently coalescing their replay would assign the same final
// sequence to different byte ranges and duplicate output during handover.
func PreserveOutputFrames() SubscribeOption {
	return func(sub *Subscriber) { sub.preserveOutputFrames = true }
}

// WithoutAutoDrive marks the subscriber as a passive proxy/fan-out that must
// not be auto-promoted to driver when the session currently has no driver. The
// driver role can still be assigned to it explicitly via ClaimDriver.
func WithoutAutoDrive() SubscribeOption {
	return func(sub *Subscriber) { sub.noAutoDrive = true }
}

// ReplacingSubscriber atomically swaps an existing subscriber for the new
// subscriber after replay catch-up. If old is no longer attached, Subscribe
// behaves like a normal addition. A driver lease transfers without changing
// its end-to-end client identity.
func ReplacingSubscriber(old *Subscriber) SubscribeOption {
	return func(sub *Subscriber) { sub.replaces = old }
}

// Out returns the channel this subscriber should be drained from.
func (s *Subscriber) Out() <-chan proto.Frame { return s.out }

// Done is closed when the subscriber has been removed (session closed or lag).
func (s *Subscriber) Done() <-chan struct{} { return s.closed }

func (s *Subscriber) close() {
	s.once.Do(func() { close(s.closed) })
}

// New creates a Session with the given id and initial OPEN metadata.
func New(id uuid.UUID, meta proto.SessionInfo) *Session {
	if meta.TaskState == "" {
		meta.TaskState = proto.TaskStateIdle
	}
	if meta.Type == "" {
		meta.Type = SessionTypeShell
	}
	return &Session{
		ID:                          id,
		StartedAt:                   time.Now(),
		meta:                        meta,
		subs:                        make(map[*Subscriber]struct{}),
		scroll:                      ringbuf.New(scrollbackBytes),
		inbound:                     make(chan proto.Frame, inboundQueueDepth),
		silenceThresholdMS:          envSilenceThresholdMS(),
		silenceDetectEnabled:        envSilenceDetectEnabled(),
		silenceRestoreByteThreshold: envSilenceRestoreByteThreshold(),
		silenceResizeGraceMS:        envSilenceResizeGraceMS(),
	}
}

// SetDriverFromUpstream marks this session as a mirror whose driver is adopted
// from upstream META rather than self-assigned. Call once right after New.
func (s *Session) SetDriverFromUpstream(v bool) {
	s.mu.Lock()
	s.driverFromUpstream = v
	s.mu.Unlock()
}

// DisableSilenceDetection makes externally-published task state authoritative.
// Mirror sessions have no local PTY activity clock (and lazy mirrors may receive
// no OUT frames at all), so running the local silence heuristic there would
// oscillate upstream "running" back to "waiting_input" on every heartbeat.
func (s *Session) DisableSilenceDetection() {
	s.mu.Lock()
	s.silenceDetectEnabled = false
	if s.silenceTimer != nil {
		s.silenceTimer.Stop()
		s.silenceTimer = nil
	}
	s.waitingFromSilence = false
	s.resetSilenceRestoreLocked()
	s.resetSilenceActivityBurstLocked()
	s.mu.Unlock()
}

// DisableListActivityNotifications suppresses periodic list refreshes caused
// only by OUT activity. Semantic changes parsed from plaintext OUT still make
// PushOut return true and remain visible to the registry owner.
func (s *Session) DisableListActivityNotifications() {
	s.mu.Lock()
	s.listActivityNotifyDisabled = true
	s.mu.Unlock()
}

// Info returns a snapshot of current metadata.
func (s *Session) Info() proto.SessionInfo {
	s.mu.RLock()
	defer s.mu.RUnlock()
	info := s.meta
	info.ID = s.ID.String()
	info.StartedAt = s.StartedAt.Unix()
	return info
}

// TailOutput returns up to the last n bytes of scrollback. Used to attach a
// short output summary to Feishu cards. Returns nil when n <= 0 or empty.
func (s *Session) TailOutput(n int) []byte {
	return s.scroll.TailBytes(n)
}

// SetSubscriberLifecycle registers callbacks fired when the subscriber count
// transitions 0→1 (first) and N→0 (last). Both fire asynchronously to avoid
// holding session locks. Pass nil for either to disable that hook. Replaces
// any previously-registered hooks.
func (s *Session) SetSubscriberLifecycle(first, last func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onFirstSubscribe = first
	s.onLastUnsubscribe = last
}

func outputLane(compressed bool) int {
	if compressed {
		return 1
	}
	return 0
}

// SetOutputCompressionSupported records the publisher capability used when
// selecting a subscriber's output format. Withdrawal disconnects compressed
// viewers so their next attach negotiates a stream the publisher can supply.
func (s *Session) SetOutputCompressionSupported(supported bool) {
	s.mu.Lock()
	s.outputCompressionSupported = supported
	var revoked []*Subscriber
	if !supported {
		for sub := range s.subs {
			if sub.compressedOutput {
				revoked = append(revoked, sub)
			}
		}
	}
	s.mu.Unlock()
	for _, sub := range revoked {
		s.removeSubscriber(sub)
	}
}

// SupportsOutputCompression reports whether the publisher can send compressed
// encrypted output, independently of any currently attached viewers.
func (s *Session) SupportsOutputCompression() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.outputCompressionSupported
}

// SetOutputSubscriberLifecycle registers asynchronous first/last hooks for one
// output format, so mixed viewers upload only the formats they consume.
func (s *Session) SetOutputSubscriberLifecycle(compressed bool, first, last func()) {
	s.mu.Lock()
	s.outputLifecycle[outputLane(compressed)].first = first
	s.outputLifecycle[outputLane(compressed)].last = last
	s.mu.Unlock()
}

func (s *Session) outputSubscriberCountsLocked() (counts [2]int) {
	for sub := range s.subs {
		counts[outputLane(sub.compressedOutput)]++
	}
	return counts
}

// OutputSubscriberCount lets asynchronous stream hooks recheck current demand
// before sending a request that could have raced with another attach/detach.
func (s *Session) OutputSubscriberCount(compressed bool) int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.outputSubscriberCountsLocked()[outputLane(compressed)]
}

func (s *Session) outputScrollLocked(compressed bool) *ringbuf.Buffer {
	if !compressed {
		return s.scroll
	}
	if s.compressedScroll == nil {
		s.compressedScroll = ringbuf.New(scrollbackBytes)
	}
	return s.compressedScroll
}

// LatestOutputSeq is the reconnect cursor for one format. Reading the unused
// compressed cursor does not allocate a second scrollback ring.
func (s *Session) LatestOutputSeq(compressed bool) uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	scroll := s.scroll
	if compressed {
		scroll = s.compressedScroll
	}
	if scroll == nil {
		return 0
	}
	return scroll.LatestSeq()
}

// SetSubscriberCountHook registers a callback fired with the new subscriber
// count on every add/remove (synchronously, lock released — must not block).
// Replaces any previous hook.
func (s *Session) SetSubscriberCountHook(fn func(int)) {
	s.mu.Lock()
	s.onSubscriberCount = fn
	s.mu.Unlock()
}

// SetMetaChangedHook registers a callback fired after Session-driven semantic
// metadata changes such as silence-heuristic state transitions. The hook runs
// outside the lock. Output-only activity uses SetActivityChangedHook when one
// is configured, and falls back to this hook for legacy callers.
func (s *Session) SetMetaChangedHook(fn func()) {
	s.mu.Lock()
	s.onMetaChanged = fn
	s.mu.Unlock()
}

// SetActivityChangedHook registers a callback for throttled output-only list
// activity. When unset, activity falls back to the metadata hook for callers
// that have not opted into separate activity coalescing.
func (s *Session) SetActivityChangedHook(fn func()) {
	s.mu.Lock()
	s.onActivityChanged = fn
	s.mu.Unlock()
}

// SetOnInput registers a callback fired after an input frame is accepted.
// Resize and other inbound frame types do not trigger it. The callback runs
// outside the session lock and should return promptly.
func (s *Session) SetOnInput(fn func()) {
	s.mu.Lock()
	s.onInput = fn
	s.mu.Unlock()
}

// SetOnAIClassified registers a callback invoked for every top-level AI command
// classified via OSC 133 C. The callback runs while s.mu is held — keep it
// non-blocking (typically start/cancel state followed by `go startSniff(...)`).
func (s *Session) SetOnAIClassified(fn func(commandLine, cwd string)) {
	s.mu.Lock()
	s.onAIClassified = fn
	s.mu.Unlock()
}

// SetOnCommandSubmitted registers a callback for executed shell command lines.
// The callback runs while s.mu is held and must not call back into Session.
func (s *Session) SetOnCommandSubmitted(fn func(commandLine string)) {
	s.mu.Lock()
	s.onCommandSubmitted = fn
	s.mu.Unlock()
}

// SetOnEchoConfirmedInput registers the conservative SSH input-history path.
// Unlike OSC 133 it does not trust raw IN: a submitted line is reported only
// after matching PTY output proved terminal echo was enabled.
func (s *Session) SetOnEchoConfirmedInput(fn func(commandLine string)) {
	s.mu.Lock()
	s.onEchoConfirmedInput = fn
	s.echoInput.reset()
	s.mu.Unlock()
}

// SetOnFirstPrompt registers a callback fired once when the shell emits its
// first OSC 133 prompt marker (ready for input). The callback runs while s.mu
// is held — keep it non-blocking (typically `go ...`).
func (s *Session) SetOnFirstPrompt(fn func()) {
	s.mu.Lock()
	s.onFirstPrompt = fn
	s.mu.Unlock()
}

// SetOnTaskStateChange registers a callback that fires on every
// task-state transition observed inside the session.
func (s *Session) SetOnTaskStateChange(fn func(sid uuid.UUID, prev, next string, meta TaskMeta)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onTaskStateChange = fn
}

// SubscriberCount returns the number of currently-attached subscribers.
func (s *Session) SubscriberCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.subs)
}

// UpdateMeta merges new cwd/title from a META frame and, on real change,
// broadcasts a META frame that reflects the full current session state
// (driver_client_id/name + cols/rows + cwd/title). The driver fields are
// critical: a "lite" META containing only cwd would make clients read
// driver_client_id="" and re-render as viewers, even when a driver is
// active. Always go through this helper instead of constructing a META
// frame manually at the caller.
//
// The return value reports whether a session-list refresh is warranted. A
// LastOutputAt-only update is retained and broadcast to attached terminals,
// but does not fan out a full LIST_RESP snapshot to every list subscriber.
func (s *Session) UpdateMeta(m proto.MetaPayload) bool {
	s.mu.Lock()
	changed := false
	listChanged := false
	prevTaskState := s.meta.TaskState
	if m.Cwd != "" && s.meta.Cwd != m.Cwd {
		s.meta.Cwd = m.Cwd
		changed = true
		listChanged = true
	}
	if m.Title != "" && s.meta.Title != m.Title {
		s.meta.Title = m.Title
		changed = true
		listChanged = true
	}
	beforeTask := s.meta
	if mergeTaskMeta(&s.meta, m) {
		changed = true
		listChanged = listChanged || taskListFieldsChanged(beforeTask, s.meta)
	}
	if prevTaskState != proto.TaskStateRunning && s.meta.TaskState == proto.TaskStateRunning {
		s.markSilenceActivityLocked(time.Now())
	}
	if s.waitingFromSilence && s.meta.TaskState != proto.TaskStateWaitingInput {
		s.waitingFromSilence = false
		s.resetSilenceRestoreLocked()
		s.resetSilenceActivityBurstLocked()
	}
	s.rescheduleSilenceTimerLocked()
	// Mirror sessions adopt the upstream's authoritative driver. Local
	// sessions never take driver fields from a META (preserves commit #4:
	// a cwd-only update must not clobber driver state).
	if s.driverFromUpstream &&
		(s.driverClientID != m.DriverClientID || s.driverClientName != m.DriverClientName) {
		s.driverClientID = m.DriverClientID
		s.driverClientName = m.DriverClientName
		changed = true
	}
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.Unlock()
	if changed {
		s.broadcastDriverMeta(metaCopy, driverID, driverName)
	}
	return listChanged
}

// UpdateCwdTitle updates cwd/title and rebroadcasts with the session's CURRENT
// driver — it never adopts a driver from the caller. Used for ANNOUNCE-driven
// cwd/title reconciliation on mirror sessions: the announce's SessionInfo
// carries no driver_client_id, so routing it through UpdateMeta (which a
// driverFromUpstream mirror treats as "adopt") would clobber the adopted
// driver to empty and flip every client back to viewer. The authoritative
// driver always arrives via the streamed META (UpdateMeta), not the announce.
func (s *Session) UpdateCwdTitle(cwd, title string) {
	s.mu.Lock()
	changed := false
	if cwd != "" && s.meta.Cwd != cwd {
		s.meta.Cwd = cwd
		changed = true
	}
	if title != "" && s.meta.Title != title {
		s.meta.Title = title
		changed = true
	}
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.Unlock()
	if changed {
		s.broadcastDriverMeta(metaCopy, driverID, driverName)
	}
}

// CompareAndSwapTitle replaces the title only when it still equals oldTitle.
// Background metadata enrichers use this so a live OSC title that arrives
// between their snapshot read and write remains authoritative.
func (s *Session) CompareAndSwapTitle(oldTitle, newTitle string) bool {
	if newTitle == "" || newTitle == oldTitle {
		return false
	}
	s.mu.Lock()
	if s.meta.Title != oldTitle {
		s.mu.Unlock()
		return false
	}
	s.meta.Title = newTitle
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.Unlock()
	s.broadcastDriverMeta(metaCopy, driverID, driverName)
	return true
}

// UpdateAdvertisedInfo reconciles metadata from an ANNOUNCE snapshot without
// adopting driver state. ANNOUNCEs are owner-published session facts, not
// subscriber-control facts.
//
// The return value reports whether a session-list refresh is warranted. The
// activity clock (LastOutputAt) is intentionally excluded when it is the only
// changed field: ANNOUNCE carries that heartbeat value, but fanning a full
// LIST_RESP to every client for each heartbeat turns presence into a large
// relay-wide broadcast. The mirror still stores the timestamp and attached
// terminal subscribers still receive the normal META update.
func (s *Session) UpdateAdvertisedInfo(info proto.SessionInfo) bool {
	s.mu.Lock()
	changed := false
	listChanged := false
	prevTaskState := s.meta.TaskState
	if info.Cwd != "" && s.meta.Cwd != info.Cwd {
		s.meta.Cwd = info.Cwd
		changed = true
		listChanged = true
	}
	if info.Title != "" && s.meta.Title != info.Title {
		s.meta.Title = info.Title
		changed = true
		listChanged = true
	}
	// Preserve the sealed envelope so /api/sessions serving a mirror
	// session returns the same title/cwd/command payload the agent
	// uploaded. Without this the mirror's meta.Sealed stays nil and
	// remote clients (mobile HTTP fetch, web) see empty content
	// fields, since the agent strips the plaintext before ANNOUNCE.
	// Empty inbound Sealed is ignored — matches the title/cwd
	// non-empty guard: an ANNOUNCE without Sealed shouldn't clobber a
	// previously-set envelope.
	if len(info.Sealed) > 0 && !bytes.Equal(s.meta.Sealed, info.Sealed) {
		s.meta.Sealed = append([]byte(nil), info.Sealed...)
		changed = true
		listChanged = true
	}
	if info.RemotePermission != s.meta.RemotePermission {
		s.meta.RemotePermission = info.RemotePermission
		changed = true
		listChanged = true
	}
	beforeTask := s.meta
	if mergeTaskInfo(&s.meta, info) {
		changed = true
		// LastOutputAt is a heartbeat/activity clock. Other task fields are
		// semantic list state and must still wake list subscribers.
		listChanged = listChanged || taskListFieldsChanged(beforeTask, s.meta)
	}
	if prevTaskState != proto.TaskStateRunning && s.meta.TaskState == proto.TaskStateRunning {
		s.markSilenceActivityLocked(time.Now())
	}
	if s.waitingFromSilence && s.meta.TaskState != proto.TaskStateWaitingInput {
		s.waitingFromSilence = false
		s.resetSilenceRestoreLocked()
		s.resetSilenceActivityBurstLocked()
	}
	s.rescheduleSilenceTimerLocked()
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.Unlock()
	if changed {
		s.broadcastDriverMeta(metaCopy, driverID, driverName)
	}
	return listChanged
}

// UpdateRemotePermission records the owner-published remote permission for
// mirror sessions. Empty keeps the backwards-compatible full-control default.
func (s *Session) UpdateRemotePermission(value string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.meta.RemotePermission = value
}

// UpdateSize records the latest PTY window size advertised by a client resize.
// Every valid resize starts repaint grace because force-sending the current
// dimensions can still make a PTY application redraw. Only a real size change
// broadcasts META so viewers are not churned by same-size repair requests.
func (s *Session) UpdateSize(cols, rows uint16) {
	s.mu.Lock()
	changed := false
	if cols > 0 && s.meta.Cols != cols {
		s.meta.Cols = cols
		changed = true
	}
	if rows > 0 && s.meta.Rows != rows {
		s.meta.Rows = rows
		changed = true
	}
	if cols > 0 && rows > 0 {
		// SIGWINCH may follow even when the dimensions are unchanged.
		s.lastResizeMono = time.Now()
		s.resetSilenceRestoreLocked()
	}
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.Unlock()
	if changed {
		s.broadcastDriverMeta(metaCopy, driverID, driverName)
	}
}

// PushOut is called by the agent reader loop for each TypeOut frame.
// It records the chunk to scrollback and fans out to current subscribers.
// Slow subscribers are dropped (their channels are closed) so they reconnect.
// It returns true when advertised task metadata changed.
//
// When the session is marked content-opaque (see MarkContentOpaque), the
// OSC 133 parser is bypassed — the data bytes are treated as ciphertext
// the relay is structurally unable to read. Task state, exit codes, and
// Summary continue to come from agent-supplied META events instead.
func (s *Session) PushOut(seq uint64, data []byte) bool {
	var metaChanged bool
	if !s.isContentOpaque() {
		metaChanged = s.updateTerminalState(data)
		if metaChanged {
			s.broadcastCurrentMeta()
		}
	}
	if seq != 0 {
		s.mu.Lock()
		s.scroll.Push(ringbuf.Chunk{Seq: seq, Data: append([]byte(nil), data...)})
		s.mu.Unlock()
	}
	frame := proto.EncodeOut(s.ID, seq, data)
	s.fanout(frame)
	return metaChanged
}

// PushCompressedOut stores and forwards a complete encoded envelope. The relay
// cannot infer terminal state from it or combine it with another envelope.
func (s *Session) PushCompressedOut(seq uint64, data []byte) {
	if seq != 0 {
		s.mu.Lock()
		s.outputScrollLocked(true).Push(ringbuf.Chunk{Seq: seq, Data: append([]byte(nil), data...)})
		s.mu.Unlock()
	}
	f := proto.EncodeOut(s.ID, seq, data)
	f.Type = proto.TypeOutCompressed
	s.fanout(f)
}

// MarkContentOpaque permanently flags this Session as carrying encrypted
// OUT bytes. PushOut stops invoking the OSC 133 parser; ringbuf storage
// and subscriber fan-out continue unchanged (the relay still routes the
// bytes, it just stops trying to read them). Idempotent; never unwinds.
//
// Called by uplink_conn the first time an inbound OUT chunk carries the
// e2eecrypto cipher_id prefix. Once set, the agent could send plaintext
// chunks mid-session (theoretically — would never happen in v1 since the
// agent locks the decision per-uplink-connection) and the relay would
// still treat the session as opaque. That bias toward "stay opaque" is
// safer than oscillating.
func (s *Session) MarkContentOpaque() {
	s.mu.Lock()
	s.contentOpaque = true
	s.mu.Unlock()
}

func (s *Session) isContentOpaque() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.contentOpaque
}

// Broadcast sends a frame (META/CLOSE) to all subscribers.
func (s *Session) Broadcast(f proto.Frame) {
	s.fanout(f)
}

// subsSnapshotPool reuses the temporary slice of subscribers fanout copies out
// of s.subs each call. PushOut is a hot path (every PTY OUT frame); without
// pooling, every chunk would allocate a fresh []*Subscriber proportional to
// the subscriber count.
var subsSnapshotPool = sync.Pool{
	New: func() any {
		buf := make([]*Subscriber, 0, 8)
		return &buf
	},
}

func (s *Session) fanout(f proto.Frame) {
	s.mu.RLock()
	if len(s.subs) == 0 {
		s.mu.RUnlock()
		return
	}
	bufPtr := subsSnapshotPool.Get().(*[]*Subscriber)
	subs := (*bufPtr)[:0]
	opaque := s.contentOpaque
	for sub := range s.subs {
		if f.Type == proto.TypeOut && sub.compressedOutput || f.Type == proto.TypeOutCompressed && !sub.compressedOutput {
			continue
		}
		subs = append(subs, sub)
	}
	s.mu.RUnlock()

	for _, sub := range subs {
		select {
		case sub.out <- f:
		default:
			if opaque || sub.compressedOutput {
				// Reset-plus-tail resync slices and concatenates bytes, which
				// destroys authenticated envelope boundaries. Reconnect instead.
				s.removeSubscriber(sub)
				continue
			}
			// The client is behind by a whole queue. Dropping it here — the old
			// behaviour — closed its websocket, and it reconnected, replayed,
			// fell behind again and came straight back: a local terminal that
			// announced "reconnecting" for as long as the flood lasted.
			//
			// A terminal cannot show every byte of a firehose anyway, and the
			// user cannot read it. Throw away what it has not caught up on and
			// hand it a coherent recent view instead. It stays attached, keeps
			// the driver, and sees a jump rather than a disconnect.
			s.resyncSubscriber(sub)
		}
	}

	// Clear references before returning to the pool so the GC can reclaim
	// any *Subscriber whose only remaining root is this buffer.
	for i := range subs {
		subs[i] = nil
	}
	*bufPtr = subs[:0]
	subsSnapshotPool.Put(bufPtr)
}

// Subscribe registers a new client outbox and replays scrollback strictly
// greater than sinceSeq. When sinceSeq is 0 the full scrollback is replayed.
// clientID is the end-to-end identifier echoed in META.driver_client_id when
// this subscriber is the active driver. clientName is the human-readable
// hostname echoed in META.driver_client_name. Both may be empty.
// Returns the subscriber and the largest seq replayed.
func (s *Session) Subscribe(sinceSeq uint64, clientID, clientName string, opts ...SubscribeOption) (*Subscriber, uint64) {
	sub := &Subscriber{
		out:        make(chan proto.Frame, subscriberQueueDepth),
		closed:     make(chan struct{}),
		clientID:   clientID,
		clientName: clientName,
	}
	for _, opt := range opts {
		opt(sub)
	}

	s.mu.Lock()
	scroll := s.outputScrollLocked(sub.compressedOutput)
	opaque := s.contentOpaque || sub.compressedOutput
	altScreen := s.altScreen
	chunks := scroll.Since(sinceSeq)
	s.mu.Unlock()
	chunks, cappedTail := capReplayTail(chunks)
	if (opaque || sub.preserveOutputFrames) && len(chunks) > subscriberQueueDepth-16 {
		// Leave room for progress, reset and META frames. Tiny envelopes can
		// exhaust the queue long before they reach the replay byte budget.
		chunks = chunks[len(chunks)-(subscriberQueueDepth-16):]
		cappedTail = true
	}
	enqueueChunks := enqueueReplayChunks
	if opaque || sub.preserveOutputFrames {
		enqueueChunks = enqueuePreservedReplayChunks
	}
	totalBytes := replayBytes(chunks)
	_ = enqueueReplayProgress(sub, s.ID, proto.ReplayProgressStart, 0, totalBytes, 0)
	// If the replay starts after evicted bytes — or after bytes we chose not to
	// send — the gap is unrecoverable: send a soft truncation marker so a fresh
	// xterm doesn't render a torn tail of cursor-addressed output on top of an
	// unrelated blank state.
	if cappedTail || replayIsTruncated(scroll.OldestSeq(), sinceSeq, len(chunks)) {
		marker := proto.EncodeOut(s.ID, 0, replayResetMarker(altScreen))
		select {
		case sub.out <- marker:
		default:
		}
	}
	var (
		// Catch-up must continue from the client's cursor even when the first
		// Since(sinceSeq) snapshot is empty. Starting at zero would replay the
		// entire buffer every time an up-to-date client re-attaches.
		lastSeq       uint64 = sinceSeq
		replayedBytes uint64
		nextProgress  uint64 = replayProgressIntervalBytes
		ok            bool
	)
	lastSeq, replayedBytes, nextProgress, ok = enqueueChunks(sub, s.ID, chunks, lastSeq, replayedBytes, totalBytes, nextProgress)
	if !ok {
		// The subscriber's queue filled before its snapshot finished, so it is
		// dropped mid-attach: it never joins s.subs, never becomes driver, and
		// its client sees the socket close. Rare now that a replay is capped at
		// replayTailCapBytes, which is two orders of magnitude below the queue
		// depth — so if this ever fires, the cap or the queue has drifted.
		logging.Info("session", "attach dropped sid=%s reason=queue-full phase=snapshot replayed=%d total=%d",
			s.ID, replayedBytes, totalBytes)
		sub.close()
		return sub, lastSeq
	}

	s.mu.Lock()
	for !s.closed {
		catchup := scroll.Since(lastSeq)
		if len(catchup) == 0 {
			break
		}
		// The first encrypted OUT can mark a mirror opaque while its initial
		// attach is replaying. Select the encoder under the same lock as the
		// snapshot so that catch-up never coalesces newly arrived ciphertext.
		if s.contentOpaque || sub.compressedOutput || sub.preserveOutputFrames {
			enqueueChunks = enqueuePreservedReplayChunks
		}
		totalBytes += replayBytes(catchup)
		s.mu.Unlock()
		lastSeq, replayedBytes, nextProgress, ok = enqueueChunks(sub, s.ID, catchup, lastSeq, replayedBytes, totalBytes, nextProgress)
		if !ok {
			// Same drop, one phase later: the session produced faster than the
			// replay could drain for long enough to fill the queue. A command
			// flooding the scrollback (yes(1), a noisy build) is exactly the
			// shape that gets here.
			logging.Info("session", "attach dropped sid=%s reason=queue-full phase=catchup replayed=%d total=%d",
				s.ID, replayedBytes, totalBytes)
			sub.close()
			return sub, lastSeq
		}
		s.mu.Lock()
	}
	closed := s.closed
	initialCount := len(s.subs)
	initialOutputCounts := s.outputSubscriberCountsLocked()
	wasEmpty := initialCount == 0
	added := false
	var (
		promotedToDriver   bool
		replacedSubscriber *Subscriber
		snapshotMeta       proto.SessionInfo
		snapshotDriverID   string
		snapshotDriverName string
	)
	formatSupported := !sub.compressedOutput || s.outputCompressionSupported
	if !closed && formatSupported && enqueueReplayProgress(sub, s.ID, proto.ReplayProgressEnd, replayedBytes, totalBytes, lastSeq) {
		if sub.replaces != nil {
			if _, exists := s.subs[sub.replaces]; exists {
				replacedSubscriber = sub.replaces
				delete(s.subs, sub.replaces)
				if s.driverSubscriber == sub.replaces {
					s.driverSubscriber = sub
					promotedToDriver = true
				}
			}
			sub.replaces = nil
		}
		s.subs[sub] = struct{}{}
		added = true
		if !s.driverFromUpstream && s.driverSubscriber == nil && !sub.noAutoDrive {
			s.driverSubscriber = sub
			s.driverClientID = sub.clientID
			s.driverClientName = sub.clientName
			promotedToDriver = true
		}
		snapshotMeta = s.meta
		snapshotDriverID = s.driverClientID
		snapshotDriverName = s.driverClientName
	}
	firstHook := s.onFirstSubscribe
	countHook := s.onSubscriberCount
	subCount := len(s.subs)
	countChanged := subCount != initialCount
	outputCounts := s.outputSubscriberCountsLocked()
	lifecycle := s.outputLifecycle
	s.mu.Unlock()

	if closed || !added {
		sub.replaces = nil
		sub.close()
		return sub, lastSeq
	}
	if replacedSubscriber != nil {
		replacedSubscriber.close()
	}
	if promotedToDriver {
		s.broadcastDriverMeta(snapshotMeta, snapshotDriverID, snapshotDriverName)
	} else {
		s.sendSnapshotMeta(sub, snapshotMeta, snapshotDriverID, snapshotDriverName)
	}
	if wasEmpty && firstHook != nil {
		go firstHook()
	}
	for lane := range lifecycle {
		if initialOutputCounts[lane] == 0 && outputCounts[lane] > 0 && lifecycle[lane].first != nil {
			go lifecycle[lane].first()
		}
		if initialOutputCounts[lane] > 0 && outputCounts[lane] == 0 && lifecycle[lane].last != nil {
			go lifecycle[lane].last()
		}
	}
	// Synchronous (not goroutine) so successive counts stay ordered — a stale
	// count arriving after a newer one would mis-render the viewer badge. The
	// hook must be non-blocking (the relay's is a non-blocking enqueue).
	if countHook != nil && countChanged {
		countHook(subCount)
	}
	return sub, lastSeq
}

// ClaimDriver makes sub the active driver, recording clientID and clientName
// as the end-to-end identifier and human-readable hostname respectively.
// Broadcasts a META frame with the new driver to all subscribers. No-op if
// sub is no longer registered with the session.
func (s *Session) ClaimDriver(sub *Subscriber, clientID, clientName string) {
	s.mu.Lock()
	if _, ok := s.subs[sub]; !ok {
		s.mu.Unlock()
		return
	}
	s.driverSubscriber = sub
	s.driverClientID = clientID
	s.driverClientName = clientName
	metaCopy := s.meta
	s.mu.Unlock()

	s.broadcastDriverMeta(metaCopy, clientID, clientName)
}

// TransferDriverIfCurrent moves an existing lease between proxy subscribers
// without overwriting a local client that claimed control during lane shutdown.
// Only the subscriber pointer changes; the public driver identity is preserved.
func (s *Session) TransferDriverIfCurrent(from, to *Subscriber) bool {
	s.mu.Lock()
	if s.driverSubscriber != from || from == nil {
		s.mu.Unlock()
		return false
	}
	if _, ok := s.subs[to]; !ok {
		s.mu.Unlock()
		return false
	}
	s.driverSubscriber = to
	s.mu.Unlock()
	// Public identity stays the same. Broadcasting it after unlocking could
	// overwrite metadata from a newer local ClaimDriver with stale identity.
	return true
}

func (s *Session) broadcastDriverMeta(meta proto.SessionInfo, driverClientID, driverClientName string) {
	payload, err := encodeMetaPayload(meta, driverClientID, driverClientName)
	if err != nil {
		return
	}
	s.Broadcast(proto.Frame{Type: proto.TypeMeta, SessionID: s.ID, Payload: payload})
}

func (s *Session) sendSnapshotMeta(sub *Subscriber, meta proto.SessionInfo, driverClientID, driverClientName string) {
	payload, err := encodeMetaPayload(meta, driverClientID, driverClientName)
	if err != nil {
		return
	}
	select {
	case sub.out <- proto.Frame{Type: proto.TypeMeta, SessionID: s.ID, Payload: payload}:
	default:
		// channel full — next fanout will drop this slow consumer normally
	}
}

func (s *Session) broadcastCurrentMeta() {
	s.mu.RLock()
	metaCopy := s.meta
	driverID := s.driverClientID
	driverName := s.driverClientName
	s.mu.RUnlock()
	s.broadcastDriverMeta(metaCopy, driverID, driverName)
}

func (s *Session) DriverClientID() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driverClientID
}

// DriverClientName returns the human-readable hostname of the current driver,
// or "" if no driver / driver didn't supply a name.
func (s *Session) DriverClientName() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driverClientName
}

// DriverFromUpstream reports whether this is a mirror session whose driver is
// dictated by upstream META (see SetDriverFromUpstream).
func (s *Session) DriverFromUpstream() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driverFromUpstream
}

func replayIsTruncated(oldestSeq, sinceSeq uint64, chunkCount int) bool {
	if chunkCount == 0 {
		return false
	}
	if sinceSeq == 0 {
		return oldestSeq > 1
	}
	return oldestSeq > sinceSeq+1
}

func replayResetMarker(altScreen bool) []byte {
	if altScreen {
		return []byte("\x1b[?1049h\x1b[2J\x1b[H")
	}
	return []byte("\x1b[2J\x1b[H")
}

func (s *Session) updateTerminalState(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	s.mu.Lock()
	changed := false
	now := time.Now()
	inResizeGrace := s.inResizeGraceLocked(now)
	if s.meta.TaskState == "" {
		s.meta.TaskState = proto.TaskStateIdle
		changed = true
	}
	oscChanged, oscActivity := s.applyOSC133Locked(data, now)
	if oscActivity {
		// Shell integration supplies an explicit command boundary, which is
		// stronger evidence of activity than a preceding resize timestamp.
		s.lastResizeMono = time.Time{}
		inResizeGrace = false
	}
	if oscChanged {
		changed = true
	} else if !inResizeGrace && s.meta.TaskState != proto.TaskStateRunning && looksLikeWaitingInput(data) && s.meta.TaskState != proto.TaskStateWaitingInput {
		prevStateW := s.meta.TaskState
		s.meta.TaskState = proto.TaskStateWaitingInput
		s.meta.AttentionAt = now.Unix()
		changed = true
		s.fireTaskStateLocked(prevStateW, proto.TaskStateWaitingInput, TaskMeta{})
	}
	// OSC 0/1/2 title scan is independent of OSC 133 and the waiting-input
	// heuristic. Same Append can carry both; the downstream
	// broadcastCurrentMeta covers both flags via the single `changed` path.
	if s.applyOSCTitleLocked(data) {
		changed = true
	}
	const tailLen = 32
	prevTail := s.termTail
	altScreenBeforeData := s.altScreen
	if len(prevTail) > 0 {
		prefixLen := tailLen - len(prevTail)
		if prefixLen > len(data) {
			prefixLen = len(data)
		}
		prefix := append(append([]byte(nil), prevTail...), data[:prefixLen]...)
		s.altScreen = scanAltScreenMode(s.altScreen, prefix)
	}
	s.altScreen = scanAltScreenMode(s.altScreen, data)
	s.termTail = appendTrailingBytes(s.termTail[:0], prevTail, data, tailLen)
	echoInputHook := s.onEchoConfirmedInput
	var confirmedInputs []string
	if echoInputHook != nil {
		confirmedInputs = s.echoInput.observeOutput(data, altScreenBeforeData)
	}

	// Silence heuristic: output arriving while we were heuristic-waiting
	// restores running only after two threshold-sized bursts in separate
	// activity windows. A single full-screen repaint can be several KB, so a
	// byte threshold alone is not evidence that a new turn started.
	// AttentionAt is intentionally NOT rolled back (2026-06-07 spec §6).
	// Existing keyword-based waiting_input is left alone because
	// waitingFromSilence == false.
	restoredFromSilence := false
	if s.waitingFromSilence && s.meta.TaskState == proto.TaskStateWaitingInput {
		if inResizeGrace {
			// SIGWINCH-driven repaint after a sidebar collapse / window
			// resize / font change. Don't count these bytes; reset the
			// accumulator so we start fresh once the grace window closes.
			s.resetSilenceRestoreLocked()
			silenceDebugLocked(s, fmt.Sprintf("restore-skip-resize-grace: chunk=%d age=%v",
				len(data), now.Sub(s.lastResizeMono)))
		} else if s.noteSilenceRestoreLocked(data, now) {
			silenceDebugLocked(s, fmt.Sprintf("restore: state waiting_input -> running (bytes=%d >= threshold=%d)",
				s.silenceRestoreBytes, s.silenceRestoreByteThreshold))
			s.meta.TaskState = proto.TaskStateRunning
			s.waitingFromSilence = false
			s.resetSilenceRestoreLocked()
			s.markSilenceActivityLocked(now)
			changed = true
			restoredFromSilence = true
		} else {
			silenceDebugLocked(s, fmt.Sprintf("restore-defer: bytes=%d < threshold=%d (chunk=%d)",
				s.silenceRestoreBytes, s.silenceRestoreByteThreshold, len(data)))
		}
	}
	if inResizeGrace {
		s.resetSilenceActivityBurstLocked()
	} else if !restoredFromSilence {
		s.noteRunningSilenceActivityLocked(data, now)
	}
	// A silence-derived waiting session remains inactive until sustained output
	// completes both restore stages. Keep its public activity clock stable while
	// only a candidate exists so list-only clients do not render the row as
	// "now" after an idle TUI repaint.
	listActivityDue := false
	meaningfulActivity := !inResizeGrace &&
		!(s.waitingFromSilence && s.meta.TaskState == proto.TaskStateWaitingInput)
	if meaningfulActivity {
		s.meta.LastOutputAt = now.Unix()
		listActivityDue = !s.listActivityNotifyDisabled &&
			(s.lastListActivityNotify.IsZero() ||
				now.Sub(s.lastListActivityNotify) >= listActivityNotifyInterval)
		if listActivityDue {
			s.lastListActivityNotify = now
		}
	}
	// Always reschedule at the tail. The helper itself decides whether to
	// arm based on the post-update state + altScreen + detect-enabled flag.
	s.rescheduleSilenceTimerLocked()
	var metaHook func()
	if restoredFromSilence {
		metaHook = s.onMetaChanged
	}
	var activityHook func()
	if listActivityDue {
		activityHook = s.onActivityChanged
		if activityHook == nil {
			activityHook = s.onMetaChanged
		}
	}
	s.mu.Unlock()
	if echoInputHook != nil {
		for _, line := range confirmedInputs {
			echoInputHook(line)
		}
	}
	if metaHook != nil {
		// Fire OUT-OF-BAND so the session list view picks up running again
		// after silence restored. The caller (PushOut) will also broadcast
		// the OUT bytes, but the registry NotifyChange path is what kicks
		// list-only subscribers (e.g. the desktop sidebar).
		metaHook()
	}
	if activityHook != nil {
		activityHook()
	}
	return changed
}

func scanAltScreenMode(alt bool, data []byte) bool {
	for i := 0; i+2 < len(data); i++ {
		if data[i] != 0x1b || data[i+1] != '[' {
			continue
		}
		j := i + 2
		if j >= len(data) || data[j] != '?' {
			continue
		}
		j++
		paramsStart := j
		for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
			j++
		}
		if j >= len(data) {
			break
		}
		final := data[j]
		if final == 'h' || final == 'l' {
			if csiParamsContainAltScreen(data[paramsStart:j]) {
				alt = final == 'h'
			}
		}
		i = j
	}
	return alt
}

func csiParamsContainAltScreen(params []byte) bool {
	value := 0
	haveDigits := false
	for _, b := range params {
		if b >= '0' && b <= '9' {
			value = value*10 + int(b-'0')
			haveDigits = true
			continue
		}
		if haveDigits && isAltScreenMode(value) {
			return true
		}
		value = 0
		haveDigits = false
	}
	return haveDigits && isAltScreenMode(value)
}

func isAltScreenMode(value int) bool {
	return value == 47 || value == 1047 || value == 1049
}

func appendTrailingBytes(dst, prev, data []byte, max int) []byte {
	if len(data) >= max {
		return append(dst, data[len(data)-max:]...)
	}
	combined := append(append([]byte(nil), prev...), data...)
	if len(combined) > max {
		combined = combined[len(combined)-max:]
	}
	return append(dst, combined...)
}

// capReplayTail trims a replay to its newest replayTailCapBytes, reporting
// whether anything was dropped so the caller can mark the view as torn.
//
// A single chunk over the cap is kept whole: sending nothing would leave the
// client with a blank terminal, which is worse than sending more than planned.
func capReplayTail(chunks []ringbuf.Chunk) ([]ringbuf.Chunk, bool) {
	return capReplayTailBytes(chunks, replayTailCapBytes)
}

func capReplayTailBytes(chunks []ringbuf.Chunk, maxBytes uint64) ([]ringbuf.Chunk, bool) {
	if len(chunks) == 0 {
		return chunks, false
	}
	var total uint64
	start := len(chunks)
	for i := len(chunks) - 1; i >= 0; i-- {
		next := total + uint64(len(chunks[i].Data))
		if next > maxBytes && start < len(chunks) {
			break
		}
		total = next
		start = i
		if total >= maxBytes {
			break
		}
	}
	return chunks[start:], start > 0 || total > maxBytes
}

func replayBytes(chunks []ringbuf.Chunk) uint64 {
	var total uint64
	for _, c := range chunks {
		total += uint64(len(c.Data))
	}
	return total
}

func enqueueReplayChunks(sub *Subscriber, id uuid.UUID, chunks []ringbuf.Chunk, lastSeq, replayedBytes, totalBytes, nextProgress uint64) (uint64, uint64, uint64, bool) {
	var (
		batchData []byte
		batchSeq  uint64
	)
	flush := func() bool {
		if len(batchData) == 0 {
			return true
		}
		select {
		case sub.out <- proto.EncodeOut(id, batchSeq, batchData):
			lastSeq = batchSeq
			replayedBytes += uint64(len(batchData))
			batchData = nil
			batchSeq = 0
		default:
			return false
		}
		for replayedBytes >= nextProgress && nextProgress > 0 {
			if !enqueueReplayProgress(sub, id, proto.ReplayProgressChunk, replayedBytes, totalBytes, lastSeq) {
				return false
			}
			nextProgress += replayProgressIntervalBytes
		}
		return true
	}
	for _, c := range chunks {
		// Flush the current batch before appending if combining would push it
		// past the target — keeps large chunks as their own frame so existing
		// progress-bytes math stays per-chunk-boundary aligned.
		if len(batchData) > 0 && len(batchData)+len(c.Data) > replayCoalesceTargetBytes {
			if !flush() {
				return lastSeq, replayedBytes, nextProgress, false
			}
		}
		batchData = append(batchData, c.Data...)
		batchSeq = c.Seq
		if len(batchData) >= replayCoalesceTargetBytes {
			if !flush() {
				return lastSeq, replayedBytes, nextProgress, false
			}
		}
	}
	if !flush() {
		return lastSeq, replayedBytes, nextProgress, false
	}
	return lastSeq, replayedBytes, nextProgress, true
}

func enqueuePreservedReplayChunks(sub *Subscriber, id uuid.UUID, chunks []ringbuf.Chunk, lastSeq, replayedBytes, totalBytes, nextProgress uint64) (uint64, uint64, uint64, bool) {
	for _, chunk := range chunks {
		f := proto.EncodeOut(id, chunk.Seq, chunk.Data)
		if sub.compressedOutput {
			f.Type = proto.TypeOutCompressed
		}
		select {
		case sub.out <- f:
			lastSeq = chunk.Seq
			replayedBytes += uint64(len(chunk.Data))
		default:
			return lastSeq, replayedBytes, nextProgress, false
		}
		for replayedBytes >= nextProgress && nextProgress > 0 {
			if !enqueueReplayProgress(sub, id, proto.ReplayProgressChunk, replayedBytes, totalBytes, lastSeq) {
				return lastSeq, replayedBytes, nextProgress, false
			}
			nextProgress += replayProgressIntervalBytes
		}
	}
	return lastSeq, replayedBytes, nextProgress, true
}

func enqueueReplayProgress(sub *Subscriber, id uuid.UUID, phase string, bytes, totalBytes, seq uint64) bool {
	payload, err := json.Marshal(proto.ReplayProgressPayload{
		Phase:      phase,
		Bytes:      bytes,
		TotalBytes: totalBytes,
		Seq:        seq,
	})
	if err != nil {
		return false
	}
	select {
	case sub.out <- proto.Frame{Type: proto.TypeReplayProgress, SessionID: id, Payload: payload}:
		return true
	default:
		return false
	}
}

// Unsubscribe removes a client outbox.
func (s *Session) Unsubscribe(sub *Subscriber) {
	s.removeSubscriber(sub)
}

// resyncSubscriber discards a subscriber's backlog and queues a coherent
// restart: the reset marker a truncated replay uses, then the tail of the
// scrollback. Cursor-addressed output cannot survive a hole, so the marker is
// what keeps the client from painting new text over an unrelated old frame.
func (s *Session) resyncSubscriber(sub *Subscriber) {
	for drained := false; !drained; {
		select {
		case <-sub.out:
		default:
			drained = true
		}
	}

	s.mu.RLock()
	alt := s.altScreen
	var chunks []ringbuf.Chunk
	if sub.preserveOutputFrames {
		chunks = s.scroll.Since(0)
	}
	s.mu.RUnlock()

	select {
	case sub.out <- proto.EncodeOut(s.ID, 0, replayResetMarker(alt)):
	default:
		return
	}
	if sub.preserveOutputFrames {
		chunks, _ = capReplayTailBytes(chunks, resyncTailBytes)
		if len(chunks) > subscriberQueueDepth-16 {
			chunks = chunks[len(chunks)-(subscriberQueueDepth-16):]
		}
		for _, chunk := range chunks {
			select {
			case sub.out <- proto.EncodeOut(s.ID, chunk.Seq, chunk.Data):
			default:
				return
			}
		}
	} else {
		tail := s.scroll.TailBytes(resyncTailBytes)
		seq := s.scroll.LatestSeq()
		if len(tail) > 0 {
			select {
			case sub.out <- proto.EncodeOut(s.ID, seq, tail):
			default:
			}
		}
	}

	s.mu.Lock()
	s.resyncCount++
	count := s.resyncCount
	due := time.Since(s.lastResyncLogged) >= resyncLogInterval
	if due {
		s.lastResyncLogged = time.Now()
	}
	s.mu.Unlock()
	if due {
		logging.Info("session", "subscriber resynced sid=%s reason=queue-full total=%d",
			s.ID, count)
	}
}

func (s *Session) removeSubscriber(sub *Subscriber) {
	s.mu.Lock()
	_, was := s.subs[sub]
	if was {
		delete(s.subs, sub)
	}
	wasDriver := s.driverSubscriber == sub
	if wasDriver {
		s.driverSubscriber = nil
		s.driverClientID = ""
		s.driverClientName = ""
	}
	nowEmpty := len(s.subs) == 0
	lastHook := s.onLastUnsubscribe
	outputEmpty := s.outputSubscriberCountsLocked()[outputLane(sub.compressedOutput)] == 0
	outputLastHook := s.outputLifecycle[outputLane(sub.compressedOutput)].last
	countHook := s.onSubscriberCount
	subCount := len(s.subs)
	metaCopy := s.meta
	s.mu.Unlock()
	sub.close()
	if wasDriver {
		s.broadcastDriverMeta(metaCopy, "", "")
	}
	if was && nowEmpty && lastHook != nil {
		go lastHook()
	}
	if was && outputEmpty && outputLastHook != nil {
		go outputLastHook()
	}
	if was && countHook != nil {
		countHook(subCount)
	}
}

// Inbound returns the channel the relay writes IN/RESIZE frames into; the
// agent reader pulls from it.
func (s *Session) Inbound() <-chan proto.Frame { return s.inbound }

func isStandaloneSubmitInput(data []byte) bool {
	return bytes.Equal(data, []byte{'\r'}) ||
		bytes.Equal(data, []byte{'\n'}) ||
		bytes.Equal(data, []byte{'\r', '\n'})
}

// SendInbound enqueues a client-originated frame for the agent.
// Returns false if the queue is full (caller may drop or disconnect the client).
func (s *Session) SendInbound(f proto.Frame) bool {
	if f.Type == proto.TypeIn {
		// Hold the same lock PushOut needs so the PTY consumer cannot produce
		// output between a successful enqueue and clearing repaint grace.
		s.mu.Lock()
		select {
		case s.inbound <- f:
			s.lastResizeMono = time.Time{}
			submitRestored := false
			var metaHook func()
			if isStandaloneSubmitInput(f.Payload) && s.waitingFromSilence &&
				s.meta.TaskState == proto.TaskStateWaitingInput {
				prev := s.meta.TaskState
				s.meta.TaskState = proto.TaskStateRunning
				s.waitingFromSilence = false
				s.resetSilenceRestoreLocked()
				s.markSilenceActivityLocked(time.Now())
				s.rescheduleSilenceTimerLocked()
				s.fireTaskStateLocked(prev, proto.TaskStateRunning, TaskMeta{})
				submitRestored = true
				metaHook = s.onMetaChanged
			}
			onInput := s.onInput
			echoInputHook := s.onEchoConfirmedInput
			var confirmedInputs []string
			if echoInputHook != nil {
				confirmedInputs = s.echoInput.observeInput(f.Payload, s.altScreen)
			}
			s.mu.Unlock()
			if submitRestored {
				s.broadcastCurrentMeta()
				if metaHook != nil {
					metaHook()
				}
			}
			if onInput != nil {
				onInput()
			}
			if echoInputHook != nil {
				for _, line := range confirmedInputs {
					echoInputHook(line)
				}
			}
			return true
		default:
			s.mu.Unlock()
			return false
		}
	}
	select {
	case s.inbound <- f:
		return true
	default:
		return false
	}
}

// Close marks the session ended, closes all subscribers, and stops accepting input.
func (s *Session) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	if s.silenceTimer != nil {
		s.silenceTimer.Stop()
		s.silenceTimer = nil
	}
	subs := s.subs
	s.subs = nil
	close(s.inbound)
	s.mu.Unlock()
	for sub := range subs {
		sub.close()
	}
}

// IsClosed reports whether the session has been closed.
func (s *Session) IsClosed() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.closed
}

// IsDriver reports whether sub is currently the session driver.
func (s *Session) IsDriver(sub *Subscriber) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driverSubscriber == sub
}

// fireTaskStateLocked invokes onTaskStateChange while s.mu is already
// held. Skips when state didn't change or no callback is registered.
func (s *Session) fireTaskStateLocked(prev, next string, meta TaskMeta) {
	if prev == next || s.onTaskStateChange == nil {
		return
	}
	s.onTaskStateChange(s.ID, prev, next, meta)
}
