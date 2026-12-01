package feishu

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type agyAdapter struct{}

func (*agyAdapter) AgentKind() string { return "agy" }

type agyHookPayload struct {
	HookEventName     string `json:"hookEventName"`
	ConversationID    string `json:"conversationId"`
	TranscriptPath    string `json:"transcriptPath"`
	LastUserInput     string `json:"lastUserInput"`
	InvocationNum     int    `json:"invocationNum"`
	InitialNumSteps   int    `json:"initialNumSteps"`
	TerminationReason string `json:"terminationReason"`
	Error             string `json:"error"`
	ToolCall          *struct {
		ID   string          `json:"id"`
		Name string          `json:"name"`
		Args json.RawMessage `json:"args"`
	} `json:"toolCall"`
}

// Parse implements HookAdapter. Waiting-input notifications for agy are driven
// by TaskStateForHook on Stop (via SetOnTaskStateChange), so Parse returns
// false to avoid duplicate cards.
func (*agyAdapter) Parse(_ json.RawMessage, _ string) (WaitingInputEvent, bool) {
	return WaitingInputEvent{}, false
}

// ParseTurn translates agy lifecycle hook payloads into structured TurnEvents
// for the Feishu anchor card.
func (*agyAdapter) ParseTurn(raw json.RawMessage, _ string) (TurnEvent, bool) {
	var p agyHookPayload
	if err := json.Unmarshal(raw, &p); err != nil {
		return TurnEvent{}, false
	}
	switch p.HookEventName {
	case "PreInvocation":
		if p.InvocationNum > 1 {
			return TurnEvent{}, false
		}
		prompt := strings.TrimSpace(p.LastUserInput)
		if prompt == "" {
			return TurnEvent{}, false
		}
		transcriptKey := p.TranscriptPath
		if transcriptKey == "" && p.ConversationID != "" {
			transcriptKey = "agy:" + p.ConversationID
		}
		return TurnEvent{
			Kind:           TurnUserPrompt,
			Text:           prompt,
			TranscriptPath: transcriptKey,
		}, true
	case "PostToolUse":
		if p.ToolCall == nil || p.ToolCall.Name == "" {
			return TurnEvent{}, false
		}
		return TurnEvent{
			Kind:     TurnToolEnd,
			ToolName: p.ToolCall.Name,
			ToolBody: strings.TrimSpace(p.Error),
		}, true
	case "Stop":
		text := lastAgyAssistantTextFromTranscript(p.TranscriptPath)
		if text == "" {
			text = strings.TrimSpace(p.Error)
		}
		return TurnEvent{Kind: TurnAssistantFinal, Text: text}, true
	default:
		return TurnEvent{}, false
	}
}

// lastAgyAssistantTextFromTranscript scans an agy transcript JSONL and returns
// the latest PLANNER_RESPONSE entry's non-empty content. When transcriptPath
// points at the compact transcript.jsonl, it prefers the sibling
// transcript_full.jsonl so long replies aren't cut off.
func lastAgyAssistantTextFromTranscript(transcriptPath string) string {
	if transcriptPath == "" {
		return ""
	}
	candidates := []string{transcriptPath}
	if filepath.Base(transcriptPath) == "transcript.jsonl" {
		fullPath := filepath.Join(filepath.Dir(transcriptPath), "transcript_full.jsonl")
		candidates = []string{fullPath, transcriptPath}
	}
	for _, path := range candidates {
		if text := scanAgyTranscriptLastReply(path); text != "" {
			return text
		}
	}
	return ""
}

func scanAgyTranscriptLastReply(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	var lastText string
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var obj struct {
			Type    string `json:"type"`
			Content string `json:"content"`
		}
		if json.Unmarshal(line, &obj) != nil {
			continue
		}
		if obj.Type == "PLANNER_RESPONSE" && strings.TrimSpace(obj.Content) != "" {
			lastText = strings.TrimSpace(obj.Content)
		}
	}
	return lastText
}
