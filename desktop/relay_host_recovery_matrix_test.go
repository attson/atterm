package main

import (
	"context"
	"testing"
	"time"

	"github.com/attson/atterm/internal/session"
	"github.com/google/uuid"
)

// Exercise real session classification and hook routing, replacing only the
// filesystem/process resolver so a cancelled lookup can be delivered late.
func TestRelayHost_AIRecoveryGenerationMatrix(t *testing.T) {
	for _, from := range []string{"claude", "codex", "agy"} {
		for _, to := range []string{"claude", "codex", "agy"} {
			t.Run(from+"_to_"+to, func(t *testing.T) {
				h := newTestRelayHost(t)
				type probe struct {
					ctx     context.Context
					capture func(string)
				}
				started := make(chan probe, 2)
				h.startSniffFn = func(ctx context.Context, _ *session.Session, _, _ string, _ int, capture func(string)) {
					started <- probe{ctx, capture}
					<-ctx.Done()
				}
				type event struct {
					id        uuid.UUID
					kind, sid string
				}
				events := make(chan event, 8)
				h.aiSidCallback = func(id uuid.UUID, kind, sid string) { events <- event{id, kind, sid} }
				id, err := h.NewSession(context.Background(), NewSessionReq{
					Command: "/bin/sh", Cwd: t.TempDir(), Cols: 80, Rows: 24,
				})
				if err != nil {
					t.Fatal(err)
				}
				sess, ok := h.server.Registry().Get(id)
				if !ok {
					t.Fatal("missing PTY session")
				}
				expectEvent := func(kind, sid string) {
					t.Helper()
					if got := receiveAIEvent(t, events); got != (event{id, kind, sid}) {
						t.Fatalf("identity = %+v, want %s/%s/%s", got, id, kind, sid)
					}
				}
				resolve := func(kind, sid string) (uuid.UUID, bool) {
					if kind == "codex" {
						return h.ResolveCodexSession(sid)
					}
					return h.ResolveAgySession(sid)
				}
				oldSID, newSID := uuid.NewString(), uuid.NewString()
				sess.PushOut(1, []byte("\x1b]133;C;"+from+"\x07"))
				first := receiveAIEvent(t, started)
				expectEvent(from, "")
				first.capture(oldSID)
				expectEvent(from, oldSID)
				sess.PushOut(2, []byte("\x1b]133;D;0\x07"))
				sess.PushOut(3, []byte("\x1b]133;C;"+to+"\x07"))
				second := receiveAIEvent(t, started)
				expectEvent(to, "")
				select {
				case <-first.ctx.Done():
				case <-time.After(time.Second):
					t.Fatal("previous resolver not cancelled")
				}
				if from != "claude" {
					if _, ok := resolve(from, oldSID); ok {
						t.Fatal("old conversation still routes to this PTY")
					}
				}
				// Callback is synchronous: any stale publication precedes the
				// next expected event, so no timing-based negative assertion.
				first.capture(uuid.NewString())
				second.capture(newSID)
				expectEvent(to, newSID)
				if to != "claude" {
					if got, ok := resolve(to, newSID); !ok || got != id {
						t.Fatalf("current conversation routes to %s/%v, want %s/true", got, ok, id)
					}
				}
				select {
				case got := <-events:
					t.Fatalf("unexpected extra identity: %+v", got)
				default:
				}
			})
		}
	}
}
