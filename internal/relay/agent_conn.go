package relay

import (
	"context"
	"encoding/json"
	"errors"
	"nhooyr.io/websocket"
	"time"

	"github.com/attson/atterm/internal/logging"
	"github.com/attson/atterm/internal/proto"
	"github.com/attson/atterm/internal/session"
)

const (
	agentReadLimit  = 17 * 1024 * 1024 // 16MiB payload + small header room
	agentWriteWait  = 10 * time.Second
	agentPingPeriod = 25 * time.Second
)

// handleAgent owns one agent's lifecycle: read the OPEN, register the session,
// then pump frames in both directions until the connection drops or CLOSE arrives.
// ownerUserID is the authenticated user's ID (empty for legacy/dev-mode paths).
func (s *Server) handleAgent(ctx context.Context, c *websocket.Conn, ownerUserID string, client trafficClient) {
	c.SetReadLimit(agentReadLimit)

	// First frame must be OPEN.
	openFrame, err := readFrame(ctx, c)
	if err != nil {
		logging.Warn("relay-agent", "read OPEN: %v", err)
		_ = c.Close(websocket.StatusPolicyViolation, "expected OPEN")
		return
	}
	if openFrame.Type != proto.TypeOpen {
		_ = c.Close(websocket.StatusPolicyViolation, "first frame must be OPEN")
		return
	}
	s.debugFrame("agent", "recv", openFrame)
	s.recordTraffic(ownerUserID, client, openFrame.Type, trafficIn, 22+len(openFrame.Payload))
	var op proto.OpenPayload
	if err := json.Unmarshal(openFrame.Payload, &op); err != nil {
		_ = c.Close(websocket.StatusPolicyViolation, "bad OPEN payload")
		return
	}
	info := proto.SessionInfo{
		Command: op.Command,
		Cwd:     op.Cwd,
		Title:   op.Title,
		Cols:    op.Cols,
		Rows:    op.Rows,
		HostID:  op.HostID,
		Host:    op.Host,
		User:    op.User,
	}
	sess := session.New(openFrame.SessionID, info)
	sess.OwnerUserID = ownerUserID
	sess.SetMetaChangedHook(s.registry.NotifyChange)
	sess.SetActivityChangedHook(s.registry.NotifyActivity)
	if _, err := s.registry.Add(sess); err != nil {
		// Owner mismatch: another user already holds this session ID.
		s.debugf("agent session_add_rejected session=%s reason=owner_mismatch", openFrame.SessionID)
		_ = c.Close(websocket.StatusCode(CloseCodeSessionIDOwnerMismatch), CloseReasonSessionIDOwnerMismatch)
		return
	}
	logging.Info("relay-agent", "session %s opened (%q)", openFrame.SessionID, op.Command)
	defer func() {
		s.removeSession(openFrame.SessionID)
		logging.Info("relay-agent", "session %s closed", openFrame.SessionID)
	}()

	// Writer pump: drains session.Inbound() (client->agent IN/RESIZE frames).
	writerCtx, cancelWriter := context.WithCancel(ctx)
	defer cancelWriter()
	go func() {
		ticker := time.NewTicker(agentPingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-writerCtx.Done():
				return
			case <-ticker.C:
				ctx, cancel := context.WithTimeout(writerCtx, agentWriteWait)
				err := c.Ping(ctx)
				cancel()
				if err != nil {
					s.debugf("agent ping_failed session=%s error=%q", openFrame.SessionID, err)
					return
				}
			case f, ok := <-sess.Inbound():
				if !ok {
					return
				}
				s.debugFrame("agent", "send", f)
				if f.Type == proto.TypeResize {
					if cols, rows, err := proto.DecodeResize(f.Payload); err == nil {
						sess.UpdateSize(cols, rows)
						s.registry.NotifyChange()
					}
				}
				ctx, cancel := context.WithTimeout(writerCtx, agentWriteWait)
				b := proto.Marshal(f)
				err := c.Write(ctx, websocket.MessageBinary, b)
				cancel()
				if err != nil {
					s.debugf("agent write_failed frame=%s session=%s error=%q", frameTypeName(f.Type), f.SessionID, err)
					return
				}
				s.recordTraffic(ownerUserID, client, f.Type, trafficOut, len(b))
			}
		}
	}()

	// Reader loop: agent's OUT/META/CLOSE frames.
	for {
		f, err := readFrame(ctx, c)
		if err != nil {
			var ce websocket.CloseError
			if !errors.As(err, &ce) && !errors.Is(err, context.Canceled) {
				logging.Debug("relay-agent", "read: %v", err)
			}
			return
		}
		s.debugFrame("agent", "recv", f)
		s.recordTraffic(ownerUserID, client, f.Type, trafficIn, 22+len(f.Payload))
		switch f.Type {
		case proto.TypeOut:
			seq, data, err := proto.DecodeOut(f.Payload)
			if err != nil {
				logging.Warn("relay-agent", "bad OUT: %v", err)
				return
			}
			sess.PushOut(seq, data)
		case proto.TypeMeta:
			var m proto.MetaPayload
			if err := json.Unmarshal(f.Payload, &m); err == nil {
				if sess.UpdateMeta(m) {
					s.registry.NotifyChange()
				}
				sess.Broadcast(f)
			}
		case proto.TypeClose:
			sess.Broadcast(f)
			return
		case proto.TypePong:
			// keepalive response; nothing to do
		default:
			logging.Warn("relay-agent", "unexpected frame type 0x%02x", f.Type)
		}
	}
}
