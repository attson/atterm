//go:build linux

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

const (
	codexProcessRolloutLookupSupported = true
	agyProcessSessionLookupSupported   = true
)

// codexRolloutOwnedByProcess returns the one candidate rollout currently open
// by rootPID or one of its descendants. The PTY child is normally a shell and
// Codex is one or two generations below it, so checking only rootPID is not
// sufficient.
func codexRolloutOwnedByProcess(rootPID int, files map[string]codexRolloutFileInfo) (string, bool) {
	if rootPID <= 0 || len(files) == 0 {
		return "", false
	}
	byPath := make(map[string]string, len(files))
	for sid, file := range files {
		byPath[filepath.Clean(file.Path)] = sid
	}

	matched := make(map[string]struct{})
	queue := []int{rootPID}
	seen := make(map[int]struct{})
	for len(queue) > 0 {
		pid := queue[0]
		queue = queue[1:]
		if _, ok := seen[pid]; ok {
			continue
		}
		seen[pid] = struct{}{}

		fds, _ := os.ReadDir(fmt.Sprintf("/proc/%d/fd", pid))
		for _, fd := range fds {
			target, err := os.Readlink(fmt.Sprintf("/proc/%d/fd/%s", pid, fd.Name()))
			if err != nil {
				continue
			}
			if sid, ok := byPath[filepath.Clean(target)]; ok {
				matched[sid] = struct{}{}
			}
		}

		children, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
		if err != nil {
			continue
		}
		for _, field := range strings.Fields(string(children)) {
			child, err := strconv.Atoi(field)
			if err == nil && child > 0 {
				queue = append(queue, child)
			}
		}
	}

	if len(matched) != 1 {
		return "", false
	}
	for sid := range matched {
		return sid, true
	}
	return "", false
}

// agySessionOwnedByProcess searches rootPID and its descendants for open
// files pointing to agy presence locks or conversation databases. Presence
// locks are held exclusively by the active conversation that owns the process,
// whereas conversation .db files can occasionally be opened transiently while
// reading summaries; therefore lock matches take precedence over db matches.
func agySessionOwnedByProcess(rootPID int, dataDir string) (string, bool) {
	if rootPID <= 0 || dataDir == "" {
		return "", false
	}
	cleanDataDir := filepath.Clean(dataDir)
	lockMatches := make(map[string]struct{})
	dbMatches := make(map[string]struct{})
	queue := []int{rootPID}
	seen := make(map[int]struct{})
	for len(queue) > 0 {
		pid := queue[0]
		queue = queue[1:]
		if _, ok := seen[pid]; ok {
			continue
		}
		seen[pid] = struct{}{}

		fds, _ := os.ReadDir(fmt.Sprintf("/proc/%d/fd", pid))
		for _, fd := range fds {
			target, err := os.Readlink(fmt.Sprintf("/proc/%d/fd/%s", pid, fd.Name()))
			if err != nil {
				continue
			}
			cleanTarget := filepath.Clean(target)
			if !strings.HasPrefix(cleanTarget, cleanDataDir) {
				continue
			}
			base := filepath.Base(cleanTarget)
			dir := filepath.Base(filepath.Dir(cleanTarget))
			if dir == "presence" && strings.HasSuffix(base, ".lock") {
				stem := strings.TrimSuffix(base, ".lock")
				if u, err := uuid.Parse(stem); err == nil && u.String() == stem {
					lockMatches[stem] = struct{}{}
				}
			} else if dir == "conversations" {
				var stem string
				if strings.HasSuffix(base, ".db") {
					stem = strings.TrimSuffix(base, ".db")
				} else if strings.HasSuffix(base, ".db-wal") {
					stem = strings.TrimSuffix(base, ".db-wal")
				}
				if stem != "" {
					if u, err := uuid.Parse(stem); err == nil && u.String() == stem {
						dbMatches[stem] = struct{}{}
					}
				}
			}
		}

		children, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
		if err != nil {
			continue
		}
		for _, field := range strings.Fields(string(children)) {
			child, err := strconv.Atoi(field)
			if err == nil && child > 0 {
				queue = append(queue, child)
			}
		}
	}

	if len(lockMatches) == 1 {
		for sid := range lockMatches {
			return sid, true
		}
	}
	if len(lockMatches) > 1 {
		return "", false
	}
	if len(dbMatches) == 1 {
		for sid := range dbMatches {
			return sid, true
		}
	}
	return "", false
}
