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
//      child agy process holds open presence/<sid>.lock or conversations/<sid>.db.
//      This is exact and concurrency-safe.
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

var activeAgyBindings = struct {
	sync.Mutex
	byCwd map[string]map[string]int
}{
	byCwd: make(map[string]map[string]int),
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

func tryRegisterAgyBinding(cwd, sid string) (func(), bool) {
	key := filepath.Clean(cwd)
	activeAgyBindings.Lock()
	defer activeAgyBindings.Unlock()
	sids := activeAgyBindings.byCwd[key]
	if sids == nil {
		sids = make(map[string]int)
		activeAgyBindings.byCwd[key] = sids
	}
	if sids[sid] > 0 {
		return nil, false
	}
	sids[sid]++
	return func() {
		activeAgyBindings.Lock()
		defer activeAgyBindings.Unlock()
		sids := activeAgyBindings.byCwd[key]
		if sids != nil {
			sids[sid]--
			if sids[sid] <= 0 {
				delete(sids, sid)
			}
			if len(sids) == 0 {
				delete(activeAgyBindings.byCwd, key)
			}
		}
	}, true
}

func agyBindingClaimed(cwd, sid string) bool {
	key := filepath.Clean(cwd)
	activeAgyBindings.Lock()
	defer activeAgyBindings.Unlock()
	return activeAgyBindings.byCwd[key][sid] > 0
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
	unregister := registerAgyResolver(cwd)
	defer unregister()

	home, err := os.UserHomeDir()
	if err != nil {
		logWarn("ai-sid", "no home for agy resolve: %v", err)
		return
	}
	dataDir := agyDataDir(home)

	capture := func(sid string) bool {
		release, ok := tryRegisterAgyBinding(cwd, sid)
		if !ok {
			return false
		}
		defer release()
		onCapture(sid)
		unregister()
		trackAgyTitle(ctx, sess, dataDir, sid)
		return true
	}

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

		if agyProcessSessionLookupSupported && rootPID > 0 {
			if sid, ok := agySessionOwnedByProcess(rootPID, dataDir); ok {
				if !agyBindingClaimed(cwd, sid) {
					if capture(sid) {
						return
					}
				}
			}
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
			if capture(sid) {
				return
			}
		case len(fresh) >= 2:
			logWarn("ai-sid", "agy resolve ambiguous (%d candidates in %s) — abort", len(fresh), cwd)
			return
		default:
			pendingSID = ""
			pendingSince = time.Time{}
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
	if stripped == "agy" || stripped == "antigravity" {
		return true
	}
	base := filepath.Base(filepath.Clean(cwd))
	return cwd != "" && base != "." && base != string(filepath.Separator) && stripped == base
}

func trackAgyTitle(ctx context.Context, sess *session.Session, dataDir, sid string) {
	lastApplied := ""
	for {
		if title, ok := readAgyTitle(dataDir, sid); ok && title != "" {
			info := sess.Info()
			if title != info.Title && (info.Title == "" || info.Title == lastApplied || agyOSCIsFallbackTitle(info.Title, info.Cwd)) {
				if sess.CompareAndSwapTitle(info.Title, title) {
					lastApplied = title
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

func startAgyKnownTitleResolve(ctx context.Context, sess *session.Session, sid string) {
	if sid == "" {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		logWarn("ai-sid", "no home for known agy title resolve: %v", err)
		return
	}
	dataDir := agyDataDir(home)
	trackAgyTitle(ctx, sess, dataDir, sid)
}
