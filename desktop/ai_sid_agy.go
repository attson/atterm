package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/attson/atterm/internal/session"
	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

// Antigravity CLI (agy) session-id resolution and title tracking.
//
// agy stores conversations in ~/.gemini/antigravity-cli (or $ANTIGRAVITY_APP_DATA_DIR):
//   - conversation_summaries.db: SQLite table conversation_summaries with columns
//     conversation_id, title, preview, workspace_uris, last_modified_time.
//   - conversations/<UUID>.db: per-conversation database.
//   - presence/<UUID>.lock: lock file held while the conversation is active.
//
// Resolution strategy:
//   1. Linux process-tree fd inspection (agySessionOwnedByProcess): rootPID or its
//      child agy process holds open presence/<sid>.lock. This is exact and
//      concurrency-safe (conversations/<sid>.db is intentionally ignored because
//      agy transiently opens other conversations' databases in the background).
//   2. Cross-platform fallback: match cwd against workspace_uris in
//      conversation_summaries.db within the generation time window. Guarded against
//      same-cwd concurrency (aborts if ambiguous).

const (
	agyResolveInterval     = 200 * time.Millisecond
	agyGenerationStartSkew = 5 * time.Second
	agyCandidateSettle     = 2 * agyResolveInterval
	agyTitleInterval       = 1 * time.Second
)

func agyDataDir(home string) string {
	if dir := os.Getenv("ANTIGRAVITY_APP_DATA_DIR"); dir != "" {
		return dir
	}
	return filepath.Join(home, ".gemini", "antigravity-cli")
}

// activeAgyBindings tracks conversation IDs currently claimed by any live pane,
// globally across all cwds so two panes can never claim the same agy conversation.
var activeAgyBindings = struct {
	sync.Mutex
	bySID map[string]int
}{
	bySID: make(map[string]int),
}

var activeAgyResolvers = struct {
	sync.Mutex
	byCwd map[string]int
}{
	byCwd: make(map[string]int),
}

func registerAgyResolver(cwd string) func() {
	key := filepath.Clean(cwd)
	activeAgyResolvers.Lock()
	defer activeAgyResolvers.Unlock()
	activeAgyResolvers.byCwd[key]++
	return func() {
		activeAgyResolvers.Lock()
		defer activeAgyResolvers.Unlock()
		activeAgyResolvers.byCwd[key]--
		if activeAgyResolvers.byCwd[key] <= 0 {
			delete(activeAgyResolvers.byCwd, key)
		}
	}
}

func agyResolverCount(cwd string) int {
	key := filepath.Clean(cwd)
	activeAgyResolvers.Lock()
	defer activeAgyResolvers.Unlock()
	return activeAgyResolvers.byCwd[key]
}

func tryRegisterAgyBinding(_ string, sid string) (func(), bool) {
	if sid == "" {
		return nil, false
	}
	activeAgyBindings.Lock()
	defer activeAgyBindings.Unlock()
	if activeAgyBindings.bySID[sid] > 0 {
		return nil, false
	}
	activeAgyBindings.bySID[sid]++
	var once sync.Once
	return func() {
		once.Do(func() {
			activeAgyBindings.Lock()
			defer activeAgyBindings.Unlock()
			activeAgyBindings.bySID[sid]--
			if activeAgyBindings.bySID[sid] <= 0 {
				delete(activeAgyBindings.bySID, sid)
			}
		})
	}, true
}

func agyBindingClaimed(_ string, sid string) bool {
	if sid == "" {
		return false
	}
	activeAgyBindings.Lock()
	defer activeAgyBindings.Unlock()
	return activeAgyBindings.bySID[sid] > 0
}

func agyWorkspaceMatchesCwd(urisJSON, cwd string) bool {
	if urisJSON == "" || cwd == "" {
		return false
	}
	cleanCwd := filepath.Clean(cwd)
	var uris []string
	if err := json.Unmarshal([]byte(urisJSON), &uris); err != nil {
		// Attempt simple string search if not valid JSON array
		return strings.Contains(urisJSON, cleanCwd)
	}
	for _, u := range uris {
		raw := strings.TrimSpace(u)
		if strings.HasPrefix(raw, "file://") {
			if parsed, err := url.Parse(raw); err == nil {
				if filepath.Clean(parsed.Path) == cleanCwd {
					return true
				}
			}
			raw = strings.TrimPrefix(raw, "file://")
		}
		if filepath.Clean(raw) == cleanCwd {
			return true
		}
	}
	return false
}

func validateAgyConversationWorkspace(dataDir, sid, cwd string) error {
	if _, err := uuid.Parse(sid); err != nil {
		return fmt.Errorf("invalid conversation id")
	}
	if cwd == "" {
		return fmt.Errorf("empty recovery cwd")
	}

	dbPath := filepath.Join(dataDir, "conversation_summaries.db")
	if _, err := os.Stat(dbPath); err != nil {
		return fmt.Errorf("conversation metadata unavailable: %w", err)
	}
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?mode=ro", dbPath))
	if err != nil {
		return fmt.Errorf("open conversation metadata: %w", err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var urisJSON string
	if err := db.QueryRowContext(ctx,
		"SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?", sid,
	).Scan(&urisJSON); err != nil {
		return fmt.Errorf("read conversation metadata: %w", err)
	}
	var uris []string
	if err := json.Unmarshal([]byte(urisJSON), &uris); err != nil {
		return fmt.Errorf("invalid conversation workspace metadata: %w", err)
	}
	if !agyWorkspaceMatchesCwd(urisJSON, cwd) {
		return fmt.Errorf("conversation workspace does not match recovery cwd")
	}
	return nil
}

func validateAgyRestoreConversation(sid, cwd string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return fmt.Errorf("resolve home directory: %w", err)
	}
	return validateAgyConversationWorkspace(agyDataDir(home), sid, cwd)
}

func parseAgyTimestamp(s string) (time.Time, bool) {
	// Standard formats written by agy/sqlite
	formats := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05.999999999Z07:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
	}
	for _, f := range formats {
		if t, err := time.Parse(f, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func findAgyCandidates(dataDir, cwd string, startedAt time.Time) []string {
	dbPath := filepath.Join(dataDir, "conversation_summaries.db")
	if _, err := os.Stat(dbPath); err != nil {
		return nil
	}
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?mode=ro", dbPath))
	if err != nil {
		return nil
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	// Filter out child/subagent conversations when parent_conversation_id exists;
	// fall back to a minimal query if an older/test schema omits that column.
	rows, err := db.QueryContext(ctx, "SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries WHERE COALESCE(parent_conversation_id, '') = ''")
	if err != nil {
		rows, err = db.QueryContext(ctx, "SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries")
		if err != nil {
			return nil
		}
	}
	defer rows.Close()

	now := time.Now()
	minTime := startedAt.Add(-agyGenerationStartSkew)
	maxTime := now.Add(agyGenerationStartSkew)

	var candidates []string
	for rows.Next() {
		var sid, uris, modTimeStr string
		if err := rows.Scan(&sid, &uris, &modTimeStr); err != nil {
			continue
		}
		if sid == "" {
			continue
		}
		if _, err := uuid.Parse(sid); err != nil {
			continue
		}
		if !agyWorkspaceMatchesCwd(uris, cwd) {
			continue
		}
		t, ok := parseAgyTimestamp(modTimeStr)
		// Newly started agy conversations can initially store Go's zero time
		// ("0001-01-01 00:00:00+00:00") before their first flush. Fall back to
		// the on-disk lock/db mtime in that case.
		if !ok || t.Year() <= 1 {
			t, ok = agyConversationFileModTime(dataDir, sid)
		}
		if ok && (t.Before(minTime) || t.After(maxTime)) {
			// Outside generation time window
			continue
		}
		if !ok {
			continue
		}
		candidates = append(candidates, sid)
	}
	return candidates
}

func agyConversationFileModTime(dataDir, sid string) (time.Time, bool) {
	for _, rel := range []string{
		filepath.Join("presence", sid+".lock"),
		filepath.Join("conversations", sid+".db-wal"),
		filepath.Join("conversations", sid+".db"),
	} {
		if info, err := os.Stat(filepath.Join(dataDir, rel)); err == nil {
			return info.ModTime(), true
		}
	}
	return time.Time{}, false
}

func startAgyResolve(ctx context.Context, sess *session.Session, cwd string, rootPID int, onCapture func(sid string)) {
	home, err := os.UserHomeDir()
	if err != nil {
		logWarn("ai-sid", "no home for agy resolve: %v", err)
		return
	}
	dataDir := agyDataDir(home)

	// On Linux, presence/<UUID>.lock on the PTY process tree is authoritative
	// and never confuses a fresh idle agy with another conversation. Track it
	// continuously so /new or /resume inside the same agy process seamlessly
	// switches the bound SID and title without falling back to cwd heuristics.
	if agyProcessSessionLookupSupported && rootPID > 0 {
		trackAgyByProcessLock(ctx, rootPID, dataDir, onCapture)
		return
	}

	unregister := registerAgyResolver(cwd)
	defer unregister()

	generationStartedAt := time.Now()
	pendingSID := ""
	var pendingSince time.Time
	sawPeerResolver := false

	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(agyResolveInterval):
		}

		if agyResolverCount(cwd) > 1 {
			sawPeerResolver = true
			pendingSID = ""
			pendingSince = time.Time{}
			continue
		}
		if sawPeerResolver {
			continue
		}

		candidates := findAgyCandidates(dataDir, cwd, generationStartedAt)
		var fresh []string
		for _, sid := range candidates {
			if !agyBindingClaimed(cwd, sid) {
				fresh = append(fresh, sid)
			}
		}

		switch {
		case len(fresh) == 1:
			sid := fresh[0]
			if pendingSID != sid {
				pendingSID = sid
				pendingSince = time.Now()
				continue
			}
			if time.Since(pendingSince) < agyCandidateSettle {
				continue
			}
			onCapture(sid)
			return
		case len(fresh) >= 2:
			logWarn("ai-sid", "agy resolve ambiguous (%d candidates in %s) — abort", len(fresh), cwd)
			return
		default:
			pendingSID = ""
			pendingSince = time.Time{}
		}
	}
}

func trackAgyByProcessLock(ctx context.Context, rootPID int, dataDir string, onCapture func(sid string)) {
	lastReportedSID := ""
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(agyResolveInterval):
		}

		if sid, ok := agySessionOwnedByProcess(rootPID, dataDir); ok && sid != lastReportedSID {
			lastReportedSID = sid
			onCapture(sid)
		}
	}
}

func readAgyTitle(dataDir, sid string) (string, bool) {
	dbPath := filepath.Join(dataDir, "conversation_summaries.db")
	if _, err := os.Stat(dbPath); err != nil {
		return "", false
	}
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?mode=ro", dbPath))
	if err != nil {
		return "", false
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
	defer cancel()

	var title, preview string
	err = db.QueryRowContext(ctx, "SELECT title, preview FROM conversation_summaries WHERE conversation_id = ?", sid).Scan(&title, &preview)
	if err != nil {
		return "", false
	}
	title = strings.TrimSpace(title)
	if title != "" {
		return title, true
	}
	preview = strings.TrimSpace(preview)
	if preview != "" {
		// Truncate long preview to fit title cleanly
		runes := []rune(preview)
		if len(runes) > 80 {
			return string(runes[:80]) + "...", true
		}
		return preview, true
	}
	return "", false
}

func agyOSCIsFallbackTitle(title, cwd string) bool {
	stripped := strings.TrimSpace(title)
	if stripped == "" || stripped == "agy" || stripped == "antigravity" || stripped == "~" {
		return true
	}
	if cwd == "" {
		return false
	}
	cleanCwd := filepath.Clean(cwd)
	if stripped == cleanCwd {
		return true
	}
	base := filepath.Base(cleanCwd)
	if base == "." || base == string(filepath.Separator) {
		return false
	}
	if stripped == base {
		return true
	}
	// Many zsh themes (e.g. oh-my-zsh) truncate long directory titles to
	// "..<suffix>" such as "..-canvas-front", "..digital-human", or "..jects/foo/bar".
	if strings.HasPrefix(stripped, "..") {
		suffix := strings.TrimPrefix(stripped, "..")
		if suffix != "" && strings.HasSuffix(cleanCwd, suffix) {
			return true
		}
	}
	// Common bash/zsh prompt titles of the form "user@host:~/path/to/base".
	if strings.Contains(stripped, ":") && strings.HasSuffix(stripped, base) {
		return true
	}
	return false
}

func trackAgyTitle(ctx context.Context, sess *session.Session, dataDir, sid, initialApplied string, onApplied func(string)) {
	lastApplied := initialApplied
	for {
		if title, ok := readAgyTitle(dataDir, sid); ok && title != "" {
			info := sess.Info()
			if title != info.Title && (info.Title == "" || info.Title == lastApplied || agyOSCIsFallbackTitle(info.Title, info.Cwd)) {
				if sess.CompareAndSwapTitle(info.Title, title) {
					lastApplied = title
					if onApplied != nil {
						onApplied(title)
					}
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(agyTitleInterval):
		}
	}
}

func startAgyKnownTitleResolve(ctx context.Context, sess *session.Session, sid, initialApplied string, onApplied func(string)) {
	if sid == "" {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		logWarn("ai-sid", "no home for known agy title resolve: %v", err)
		return
	}
	dataDir := agyDataDir(home)
	trackAgyTitle(ctx, sess, dataDir, sid, initialApplied, onApplied)
}
