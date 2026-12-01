package main

import (
	"testing"

	"github.com/google/uuid"
)

func TestRelayHostResolveCodexSessionRequiresUniqueConversationOwner(t *testing.T) {
	conversationID := "01a17b28-7aff-72c1-b292-a4510d537d46"
	firstID := uuid.MustParse("00000000-0000-0000-0000-0000000000aa")
	secondID := uuid.MustParse("00000000-0000-0000-0000-0000000000bb")

	h := &relayHost{sessions: map[uuid.UUID]*activeSession{
		firstID: {
			matchesCodexConversation: func(got string) bool { return got == conversationID },
		},
		secondID: {
			matchesCodexConversation: func(string) bool { return false },
		},
	}}

	if got, ok := h.ResolveCodexSession(conversationID); !ok || got != firstID {
		t.Fatalf("ResolveCodexSession() = %s, %v, want %s, true", got, ok, firstID)
	}
	if got, ok := h.ResolveCodexSession("01a17b28-7aff-72c1-b292-a4510d537d47"); ok || got != uuid.Nil {
		t.Fatalf("unbound ResolveCodexSession() = %s, %v, want nil, false", got, ok)
	}

	h.sessions[secondID].matchesCodexConversation = func(got string) bool { return got == conversationID }
	if got, ok := h.ResolveCodexSession(conversationID); ok || got != uuid.Nil {
		t.Fatalf("ambiguous ResolveCodexSession() = %s, %v, want nil, false", got, ok)
	}
}

func TestRelayHostResolveAgySessionRequiresUniqueConversationOwner(t *testing.T) {
	conversationID := "b51526f6-431d-4616-a995-828fea5bd199"
	processOwnedID := "2753c6bb-55bb-432e-a68e-8379c833bc82"
	firstID := uuid.MustParse("00000000-0000-0000-0000-0000000000cc")
	secondID := uuid.MustParse("00000000-0000-0000-0000-0000000000dd")

	adopted := ""
	h := &relayHost{sessions: map[uuid.UUID]*activeSession{
		firstID: {
			matchesAgyConversation:     func(got string) bool { return got == conversationID },
			ownsAgyProcessConversation: func(string) bool { return false },
		},
		secondID: {
			matchesAgyConversation:     func(got string) bool { return got == adopted },
			ownsAgyProcessConversation: func(got string) bool { return got == processOwnedID },
			adoptProcessOwnedAgyConversation: func(got string) bool {
				adopted = got
				return true
			},
		},
	}}

	if got, ok := h.ResolveAgySession(conversationID); !ok || got != firstID {
		t.Fatalf("ResolveAgySession(bound) = %s, %v, want %s, true", got, ok, firstID)
	}
	if got, ok := h.ResolveAgySession("99999999-9999-9999-9999-999999999999"); ok || got != uuid.Nil {
		t.Fatalf("unbound ResolveAgySession() = %s, %v, want nil, false", got, ok)
	}

	if agyProcessSessionLookupSupported {
		if got, ok := h.ResolveAgySession(processOwnedID); !ok || got != secondID {
			t.Fatalf("ResolveAgySession(process-owned) = %s, %v, want %s, true", got, ok, secondID)
		}
		if adopted != processOwnedID {
			t.Fatalf("adopted = %q, want %q", adopted, processOwnedID)
		}
	}

	h.sessions[secondID].matchesAgyConversation = func(got string) bool { return got == conversationID }
	if got, ok := h.ResolveAgySession(conversationID); ok || got != uuid.Nil {
		t.Fatalf("ambiguous ResolveAgySession() = %s, %v, want nil, false", got, ok)
	}
}
