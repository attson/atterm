package main

import "github.com/google/uuid"

// ResolveCodexSession returns the sole active atterm session whose current AI
// resolver generation owns aiSessionID. A shared Codex app-server can emit hook
// events for many terminal clients from one daemon environment, so zero or
// multiple matches must fail closed rather than guessing an owner.
func (h *relayHost) ResolveCodexSession(aiSessionID string) (uuid.UUID, bool) {
	if h == nil || aiSessionID == "" {
		return uuid.Nil, false
	}

	h.mu.Lock()
	active := make(map[uuid.UUID]*activeSession, len(h.sessions))
	for sid, session := range h.sessions {
		active[sid] = session
	}
	h.mu.Unlock()

	match := uuid.Nil
	for sid, session := range active {
		if session == nil || session.matchesCodexConversation == nil || !session.matchesCodexConversation(aiSessionID) {
			continue
		}
		if match != uuid.Nil {
			return uuid.Nil, false
		}
		match = sid
	}
	return match, match != uuid.Nil
}

// ResolveAgySession returns the sole active atterm session that owns
// aiSessionID. Like Codex, agy's shared language server executes hooks from a
// daemon environment shared across terminals, so ATTERM_SESSION_ID cannot be
// trusted. If no session has bound aiSessionID yet, Linux process-tree lookup
// checks for a unique active agy pane currently holding presence/<sid>.lock so
// the very first SessionStart/PreInvocation hook never loses the 200ms poll race.
func (h *relayHost) ResolveAgySession(aiSessionID string) (uuid.UUID, bool) {
	if h == nil || aiSessionID == "" {
		return uuid.Nil, false
	}

	h.mu.Lock()
	active := make(map[uuid.UUID]*activeSession, len(h.sessions))
	for sid, sess := range h.sessions {
		active[sid] = sess
	}
	h.mu.Unlock()

	match := uuid.Nil
	for sid, sess := range active {
		if sess == nil || sess.matchesAgyConversation == nil || !sess.matchesAgyConversation(aiSessionID) {
			continue
		}
		if match != uuid.Nil {
			return uuid.Nil, false
		}
		match = sid
	}
	if match != uuid.Nil {
		return match, true
	}

	if !agyProcessSessionLookupSupported {
		return uuid.Nil, false
	}
	var owner *activeSession
	for sid, sess := range active {
		if sess == nil || sess.ownsAgyProcessConversation == nil || !sess.ownsAgyProcessConversation(aiSessionID) {
			continue
		}
		if match != uuid.Nil {
			return uuid.Nil, false
		}
		match = sid
		owner = sess
	}
	if match == uuid.Nil || owner == nil || owner.adoptProcessOwnedAgyConversation == nil {
		return uuid.Nil, false
	}
	if !owner.adoptProcessOwnedAgyConversation(aiSessionID) {
		return uuid.Nil, false
	}
	return match, true
}
