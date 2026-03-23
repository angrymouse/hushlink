// Package stt maintains a rolling audio buffer and transcribes via whisper.cpp.
package stt

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"encore.app/alerts"
	"encore.dev/rlog"
)

const (
	// bufferDuration is how much audio we keep in the rolling buffer.
	bufferDuration = 9 * time.Second

	// sampleRate for whisper.cpp input (16kHz mono 16-bit PCM).
	sampleRate = 16000

	// bufferBytes = 9s * 16000 samples/s * 2 bytes/sample = 288,000 bytes.
	bufferBytes = 9 * sampleRate * 2

	// transcribeInterval is how often we submit the rolling buffer, so the
	// 9-second window overlaps by 3 seconds between runs.
	transcribeInterval = 6 * time.Second

	// minTranscribeBytes waits for a full 9-second rolling window of audio
	// before running live transcription.
	minTranscribeBytes = bufferBytes

	// transcribeTimeout bounds a single whisper invocation.
	transcribeTimeout = 20 * time.Second

	// whisperErrorLogInterval suppresses repeated identical whisper failures.
	whisperErrorLogInterval = time.Minute

	openRouterChatCompletionsURL = "https://openrouter.ai/api/v1/chat/completions"
	defaultOpenRouterModel       = "openai/gpt-audio-mini"
	defaultTranscriptionLanguage = "en"
	maxConfiguredPhrases         = 5

	// silenceRMSThreshold is the RMS amplitude below which PCM audio is
	// considered silent and skipped without calling the AI. ~-60dB relative
	// to 16-bit full scale.
	silenceRMSThreshold       = 30
	matchSnoozeDefaultWindows = 3

	devAudioReplayEnv = "VEIL_ENABLE_DEV_AUDIO_REPLAY"
)

var secrets struct {
	OpenRouterAPIKey string
}

// session holds the rolling audio buffer for one peer connection.
type session struct {
	mu sync.Mutex

	buf     *ringBuffer
	phrases []string

	pendingMatchedPhrase   string
	pendingMatchedAt       time.Time
	suppressedMatchWindows int
	watchChannelToken      string
	watchChannelSecret     string

	lastTranscribeAt time.Time
	transcribing     bool

	lastActivityAt time.Time

	lastTranscriptionError   string
	lastTranscriptionErrorAt time.Time

	lastDebugPCM        []byte
	lastDebugAt         time.Time
	lastDebugRMS        float64
	lastDebugStatus     string
	lastDebugTranscript string
}

type TranscriptionRequest struct {
	SessionID string
	PCM       []byte
	Phrases   []string
}

type whisperRunnerFunc func(context.Context, TranscriptionRequest) (string, error)
type audioCaptureSaverFunc func(context.Context, string, []byte) (string, error)

var (
	sessions   = make(map[string]*session)
	sessionsMu sync.RWMutex

	// whisperModelPath is the path to the whisper.cpp model file.
	// Set via WHISPER_MODEL_PATH env var or defaults to a sensible path.
	whisperModelPath = getWhisperModelPath()

	// whisperBinPath is the path to the whisper.cpp binary.
	whisperBinPath = getWhisperBinPath()

	openRouterAPIKey  = getOpenRouterAPIKey()
	openRouterModel   = getOpenRouterModel()
	confirmationModel = getConfirmationModel()

	transcriptionLanguage = getTranscriptionLanguage()
	whisperRunner         = runTranscription
	audioCaptureSaver     = getAudioCaptureSaver()
)

var (
	wordPattern          = regexp.MustCompile(`[[:alnum:]]{2,}`)
	bracketOnlyPattern   = regexp.MustCompile(`^\s*\[[^]]+\]\s*$`)
	filenameSafePattern  = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
	noSpeechPattern      = regexp.MustCompile(`(?i)\[\s*no speech\s*\]`)
	inaudiblePattern     = regexp.MustCompile(`(?i)\[\s*inaudible\s*\]`)
	noMatchPattern       = regexp.MustCompile(`(?i)\[\s*no(?:_| )match\s*\]`)
	unrelatedPattern     = regexp.MustCompile(`(?i)\[\s*unrelated\s*\]`)
	openRouterHTTPClient = &http.Client{
		Transport: &http.Transport{
			MaxIdleConns:        10,
			MaxIdleConnsPerHost: 2,
			IdleConnTimeout:     90 * time.Second,
		},
	}
)

func logInfo(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Info(msg, keysAndValues...)
}

func logError(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Error(msg, keysAndValues...)
}

// PushAudioParams contains raw PCM audio to push into the rolling buffer.
type PushAudioParams struct {
	SessionID string `json:"session_id"`
	// PCM16 is raw 16-bit PCM audio at 16kHz mono, base64-encoded.
	PCM16 []byte `json:"pcm16"`
}

// PushAudioResponse is empty on success.
type PushAudioResponse struct{}

// AppendPCM appends decoded PCM16 audio into the session's rolling buffer and
// schedules a throttled background transcription when enough audio accumulates.
func AppendPCM(sessionID string, pcm []byte) error {
	if sessionID == "" {
		return fmt.Errorf("missing session_id")
	}
	if len(pcm) == 0 {
		return nil
	}

	s := getOrCreateSession(sessionID)
	now := time.Now()

	var (
		bufferLen        int
		shouldTranscribe bool
		pcmSnapshot      []byte
	)

	s.mu.Lock()
	s.buf.Write(pcm)
	bufferLen = s.buf.Len()

	if !s.transcribing &&
		bufferLen >= minTranscribeBytes &&
		(s.lastTranscribeAt.IsZero() || now.Sub(s.lastTranscribeAt) >= transcribeInterval) {
		s.transcribing = true
		s.lastTranscribeAt = now
		pcmSnapshot = s.buf.Snapshot()
		shouldTranscribe = true
	}
	s.mu.Unlock()

	if shouldTranscribe {
		go transcribeAndLog(sessionID, pcmSnapshot)
	}

	return nil
}

// ConfigureSession stores the currently armed duress phrases for one session.
func ConfigureSession(sessionID string, phrases []string, watchChannelToken string, watchChannelSecret string) error {
	if strings.TrimSpace(sessionID) == "" {
		return fmt.Errorf("missing session_id")
	}

	s := getOrCreateSession(sessionID)
	s.mu.Lock()
	s.phrases = normalizeConfiguredPhrases(phrases)
	s.watchChannelToken = strings.TrimSpace(watchChannelToken)
	s.watchChannelSecret = strings.TrimSpace(watchChannelSecret)
	s.mu.Unlock()
	return nil
}

// PushAudio appends PCM audio to the session's 9-second rolling buffer.
//
//encore:api public method=POST path=/stt/push
func PushAudio(ctx context.Context, req *PushAudioParams) (*PushAudioResponse, error) {
	if err := AppendPCM(req.SessionID, req.PCM16); err != nil {
		return nil, err
	}

	return &PushAudioResponse{}, nil
}

// TranscribeParams identifies which session to transcribe.
type TranscribeParams struct {
	SessionID string `json:"session_id"`
}

// TranscribeResponse contains the transcription text.
type TranscribeResponse struct {
	Text string `json:"text"`
}

// ConsumeMatchParams identifies which session to read a pending phrase match from.
type ConsumeMatchParams struct {
	SessionID string `json:"session_id"`
}

// ConsumeMatchResponse returns and clears the oldest pending matched phrase.
type ConsumeMatchResponse struct {
	Matched       bool       `json:"matched"`
	MatchedPhrase string     `json:"matched_phrase,omitempty"`
	DetectedAt    *time.Time `json:"detected_at,omitempty"`
}

type SnoozeMatchParams struct {
	SessionID string `json:"session_id"`
	Windows   int    `json:"windows,omitempty"`
}

type SnoozeMatchResponse struct {
	SuppressedWindows int `json:"suppressed_windows"`
}

type LastDebugChunkParams struct {
	SessionID string `json:"session_id"`
}

type LastDebugChunkResponse struct {
	Available  bool       `json:"available"`
	WAVBase64  string     `json:"wav_base64,omitempty"`
	CapturedAt *time.Time `json:"captured_at,omitempty"`
	PCMBytes   int        `json:"pcm_bytes,omitempty"`
	RMS        int        `json:"rms,omitempty"`
	Status     string     `json:"status,omitempty"`
	Transcript string     `json:"transcript,omitempty"`
}

// Transcribe runs whisper.cpp on the current 9-second buffer and returns the text.
//
//encore:api public method=POST path=/stt/transcribe
func Transcribe(ctx context.Context, req *TranscribeParams) (*TranscribeResponse, error) {
	s := getSession(req.SessionID)
	if s == nil {
		return &TranscribeResponse{Text: ""}, nil
	}

	s.mu.Lock()
	pcm := s.buf.Snapshot()
	s.mu.Unlock()

	if len(pcm) == 0 {
		return &TranscribeResponse{Text: ""}, nil
	}

	text, err := transcribePCM(ctx, req.SessionID, pcm, "")
	if err != nil {
		return nil, err
	}

	return &TranscribeResponse{Text: text}, nil
}

// ConsumeMatch returns and clears a pending exact phrase match for one session.
//
//encore:api public method=POST path=/stt/match/consume
func ConsumeMatch(ctx context.Context, req *ConsumeMatchParams) (*ConsumeMatchResponse, error) {
	_ = ctx

	if strings.TrimSpace(req.SessionID) == "" {
		return nil, fmt.Errorf("missing session_id")
	}

	s := getSession(req.SessionID)
	if s == nil {
		return &ConsumeMatchResponse{Matched: false}, nil
	}

	s.mu.Lock()
	matchedPhrase := s.pendingMatchedPhrase
	detectedAt := s.pendingMatchedAt
	s.pendingMatchedPhrase = ""
	s.pendingMatchedAt = time.Time{}
	s.mu.Unlock()

	if matchedPhrase == "" {
		return &ConsumeMatchResponse{Matched: false}, nil
	}

	detectedAt = detectedAt.UTC()
	return &ConsumeMatchResponse{
		Matched:       true,
		MatchedPhrase: matchedPhrase,
		DetectedAt:    &detectedAt,
	}, nil
}

// SnoozeMatch clears any queued exact match and suppresses the next few
// transcription windows for this session so overlapping buffers do not
// immediately retrigger after the user cancels an alert.
//
//encore:api public method=POST path=/stt/match/snooze
func SnoozeMatch(ctx context.Context, req *SnoozeMatchParams) (*SnoozeMatchResponse, error) {
	_ = ctx

	if strings.TrimSpace(req.SessionID) == "" {
		return nil, fmt.Errorf("missing session_id")
	}

	windows := req.Windows
	if windows <= 0 {
		windows = matchSnoozeDefaultWindows
	}

	s := getSession(req.SessionID)
	if s == nil {
		return &SnoozeMatchResponse{SuppressedWindows: windows}, nil
	}

	s.mu.Lock()
	s.pendingMatchedPhrase = ""
	s.pendingMatchedAt = time.Time{}
	if windows > s.suppressedMatchWindows {
		s.suppressedMatchWindows = windows
	}
	remaining := s.suppressedMatchWindows
	s.mu.Unlock()

	return &SnoozeMatchResponse{SuppressedWindows: remaining}, nil
}

// CloseSessionParams identifies which session to close.
type CloseSessionParams struct {
	SessionID string `json:"session_id"`
}

// CloseSession removes a session and frees its buffer.
//
//encore:api public method=POST path=/stt/close
func CloseSession(ctx context.Context, req *CloseSessionParams) error {
	sessionsMu.Lock()
	delete(sessions, req.SessionID)
	sessionsMu.Unlock()
	return nil
}

// runTranscription dispatches to OpenRouter when configured, otherwise falls
// back to the local whisper.cpp binary.
func runTranscription(ctx context.Context, req TranscriptionRequest) (string, error) {
	if openRouterAPIKey != "" {
		return runOpenRouter(ctx, req)
	}
	return runWhisper(ctx, req.PCM)
}

// runWhisper shells out to whisper.cpp with a temporary WAV file.
func runWhisper(ctx context.Context, pcm []byte) (string, error) {
	// whisper.cpp expects a WAV file; build a minimal WAV header for 16kHz mono 16-bit.
	wav := pcmToWAV(pcm)

	tmpFile, err := os.CreateTemp("", "veil-whisper-*.wav")
	if err != nil {
		return "", fmt.Errorf("create temp wav: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	if _, err := tmpFile.Write(wav); err != nil {
		tmpFile.Close()
		return "", fmt.Errorf("write temp wav: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return "", fmt.Errorf("close temp wav: %w", err)
	}

	cmd := exec.CommandContext(ctx,
		whisperBinPath,
		"--model", whisperModelPath,
		"--language", transcriptionLanguage,
		"--no-timestamps",
		"--no-prints",
		"--file", tmpPath,
	)

	out, err := cmd.CombinedOutput()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			return "", fmt.Errorf("whisper exit %d: %s", exitErr.ExitCode(), strings.TrimSpace(string(out)))
		}
		return "", err
	}

	return string(bytes.TrimSpace(out)), nil
}

func runOpenRouter(ctx context.Context, req TranscriptionRequest) (string, error) {
	return runOpenRouterWithModel(ctx, req, openRouterModel)
}

func buildOpenRouterPayload(model string, req TranscriptionRequest) ([]byte, error) {
	wav := pcmToWAV(req.PCM)
	base64Audio := base64.StdEncoding.EncodeToString(wav)

	payload := map[string]any{
		"model":       model,
		"temperature": 0,
		"max_tokens":  4096,
		"messages": []map[string]any{
			{
				"role":    "system",
				"content": buildOpenRouterPrompt(req.Phrases),
			},
			{
				"role": "user",
				"content": []map[string]any{
					{
						"type": "text",
						"text": "Analyze the attached audio and return only the allowed output.",
					},
					{
						"type": "input_audio",
						"input_audio": map[string]string{
							"data":   base64Audio,
							"format": "wav",
						},
					},
				},
			},
		},
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal openrouter request: %w", err)
	}
	return body, nil
}

func runOpenRouterWithModel(ctx context.Context, req TranscriptionRequest, model string) (string, error) {
	body, err := buildOpenRouterPayload(model, req)
	if err != nil {
		return "", err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, openRouterChatCompletionsURL, bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("build openrouter request: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+openRouterAPIKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://hushlink.tech")
	httpReq.Header.Set("X-Title", "Hush Link")

	resp, err := openRouterHTTPClient.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("openrouter request: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("read openrouter response: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("openrouter %d: %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
	}

	var parsed struct {
		Choices []struct {
			Message struct {
				Content any `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return "", fmt.Errorf("decode openrouter response: %w", err)
	}
	if len(parsed.Choices) == 0 {
		return "", fmt.Errorf("openrouter returned no choices")
	}

	return extractOpenRouterText(parsed.Choices[0].Message.Content), nil
}

func extractOpenRouterText(content any) string {
	switch value := content.(type) {
	case string:
		return strings.TrimSpace(value)
	case []any:
		var parts []string
		for _, item := range value {
			entry, ok := item.(map[string]any)
			if !ok {
				continue
			}
			text, _ := entry["text"].(string)
			if strings.TrimSpace(text) == "" {
				continue
			}
			parts = append(parts, strings.TrimSpace(text))
		}
		return strings.TrimSpace(strings.Join(parts, " "))
	default:
		return ""
	}
}

// LastDebugChunk returns the latest 9-second transcription window as WAV for
// developer inspection when the debug flag is enabled.
//
//encore:api public method=POST path=/stt/dev/last-chunk
func LastDebugChunk(ctx context.Context, req *LastDebugChunkParams) (*LastDebugChunkResponse, error) {
	_ = ctx

	if !devAudioReplayEnabled() {
		return &LastDebugChunkResponse{Available: false}, nil
	}
	if strings.TrimSpace(req.SessionID) == "" {
		return nil, fmt.Errorf("missing session_id")
	}

	s := getSession(req.SessionID)
	if s == nil {
		return &LastDebugChunkResponse{Available: false}, nil
	}

	s.mu.Lock()
	pcm := append([]byte(nil), s.lastDebugPCM...)
	capturedAt := s.lastDebugAt
	rms := s.lastDebugRMS
	status := s.lastDebugStatus
	transcript := strings.TrimSpace(s.lastDebugTranscript)
	s.mu.Unlock()

	if len(pcm) == 0 {
		return &LastDebugChunkResponse{Available: false}, nil
	}

	var capturedAtValue *time.Time
	if !capturedAt.IsZero() {
		utc := capturedAt.UTC()
		capturedAtValue = &utc
	}

	return &LastDebugChunkResponse{
		Available:  true,
		WAVBase64:  base64.StdEncoding.EncodeToString(pcmToWAV(pcm)),
		CapturedAt: capturedAtValue,
		PCMBytes:   len(pcm),
		RMS:        int(math.Round(rms)),
		Status:     status,
		Transcript: transcript,
	}, nil
}

// isSilentPCM returns true if the 16-bit LE PCM audio has RMS energy below
// the silence threshold, meaning there's no meaningful audio to transcribe.
func isSilentPCM(pcm []byte) bool {
	return pcmRMS(pcm) < silenceRMSThreshold
}

func pcmRMS(pcm []byte) float64 {
	if len(pcm) < 2 {
		return 0
	}

	var sumSquares float64
	sampleCount := len(pcm) / 2
	for i := 0; i+1 < len(pcm); i += 2 {
		sample := int16(binary.LittleEndian.Uint16(pcm[i : i+2]))
		sumSquares += float64(sample) * float64(sample)
	}

	return math.Sqrt(sumSquares / float64(sampleCount))
}

func transcribeAndLog(sessionID string, pcm []byte) {
	defer markTranscriptionComplete(sessionID)

	processingStartedAt := time.Now()
	rms := pcmRMS(pcm)
	storeLastDebugChunk(sessionID, pcm, rms)

	if rms < silenceRMSThreshold {
		setLastDebugChunkOutcome(sessionID, "silent", "")
		logInfo("audio silent, skipping transcription",
			"session_id", sessionID,
			"pcm_bytes", len(pcm),
			"rms", int(math.Round(rms)),
			"processing_duration_ms", time.Since(processingStartedAt).Milliseconds(),
		)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), transcribeTimeout)
	defer cancel()

	capturePath := ""
	if audioCaptureSaver != nil {
		savedPath, err := audioCaptureSaver(ctx, sessionID, pcm)
		if err != nil {
			logError("audio capture failed",
				"session_id", sessionID,
				"pcm_bytes", len(pcm),
				"err", err,
			)
		} else if savedPath != "" {
			capturePath = savedPath
			logInfo("audio capture saved",
				"session_id", sessionID,
				"pcm_bytes", len(pcm),
				"capture_path", capturePath,
			)
		}
	}

	if _, err := transcribePCM(ctx, sessionID, pcm, capturePath); err != nil {
		setLastDebugChunkOutcome(sessionID, "error", err.Error())
		return
	}
}

func transcribePCM(ctx context.Context, sessionID string, pcm []byte, capturePath string) (string, error) {
	processingStartedAt := time.Now()
	phrases := sessionPhrases(sessionID)
	transcriptionStartedAt := time.Now()
	text, err := whisperRunner(ctx, TranscriptionRequest{
		SessionID: sessionID,
		PCM:       pcm,
		Phrases:   phrases,
	})
	transcriptionDuration := time.Since(transcriptionStartedAt)
	if err != nil {
		maybeLogTranscriptionError(sessionID, len(pcm), err, transcriptionDuration)
		return "", err
	}

	text = normalizeTranscriptOutput(strings.TrimSpace(text), phrases)
	setLastDebugChunkOutcome(sessionID, "transcribed", text)

	baseKeysAndValues := []any{
		"session_id", sessionID,
		"pcm_bytes", len(pcm),
		"phrases_configured", len(phrases),
		"provider", transcriptionProvider(),
		"model", transcriptionModel(),
		"text", text,
	}
	if capturePath != "" {
		baseKeysAndValues = append(baseKeysAndValues, "capture_path", capturePath)
	}
	logInfo("transcript raw", appendTranscriptionTimingFields(baseKeysAndValues, transcriptionDuration, processingStartedAt)...)

	suppressedMatch, suppressedRemaining := consumeMatchSuppressionWindow(sessionID)

	if matchedPhrase := exactConfiguredPhrase(text, phrases); matchedPhrase != "" {
		if suppressedMatch {
			logInfo("phrase match suppressed",
				"session_id", sessionID,
				"matched_phrase", matchedPhrase,
				"suppressed_windows_remaining", suppressedRemaining,
				"transcription_duration_ms", transcriptionDuration.Milliseconds(),
				"processing_duration_ms", time.Since(processingStartedAt).Milliseconds(),
			)
			return "", nil
		}
		// Double-check with the more capable model before triggering an alert.
		confirmed, confirmationDuration := confirmMatchWithProModel(ctx, pcm, phrases, matchedPhrase, sessionID)
		matchKeysAndValues := appendTranscriptionTimingFields(baseKeysAndValues, transcriptionDuration, processingStartedAt)
		matchKeysAndValues = append(matchKeysAndValues, "matched_phrase", matchedPhrase)
		if confirmationDuration > 0 {
			matchKeysAndValues = append(matchKeysAndValues, "confirmation_duration_ms", confirmationDuration.Milliseconds())
		}
		if confirmed {
			queuePendingMatch(sessionID, matchedPhrase)
			triggerSessionAlert(sessionID, matchedPhrase)
			logInfo("phrase match confirmed", matchKeysAndValues...)
			return matchedPhrase, nil
		}
		logInfo("phrase match rejected by confirmation model", matchKeysAndValues...)
		return "", nil
	}

	if reason, ok := filteredTranscriptReason(text, phrases); ok {
		filteredKeysAndValues := appendTranscriptionTimingFields(baseKeysAndValues, transcriptionDuration, processingStartedAt)
		filteredKeysAndValues = append(filteredKeysAndValues, "filter_reason", reason)
		logInfo("transcript filtered", filteredKeysAndValues...)
		return "", nil
	}

	logInfo("transcript", appendTranscriptionTimingFields(baseKeysAndValues, transcriptionDuration, processingStartedAt)...)

	return text, nil
}

func appendTranscriptionTimingFields(keysAndValues []any, transcriptionDuration time.Duration, processingStartedAt time.Time) []any {
	result := append([]any{}, keysAndValues...)
	result = append(result,
		"transcription_duration_ms", transcriptionDuration.Milliseconds(),
		"processing_duration_ms", time.Since(processingStartedAt).Milliseconds(),
	)
	return result
}

func looksLikeSpeech(text string) bool {
	_, filtered := filteredTranscriptReason(normalizeTranscriptOutput(text, nil), nil)
	return !filtered
}

func normalizeTranscriptOutput(text string, phrases []string) string {
	trimmed := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	if trimmed == "" {
		return ""
	}
	if noSpeechPattern.MatchString(trimmed) {
		return "[no speech]"
	}
	if inaudiblePattern.MatchString(trimmed) {
		return "[inaudible]"
	}
	if len(phrases) > 0 && unrelatedPattern.MatchString(trimmed) {
		return "[unrelated]"
	}
	if len(phrases) > 0 && noMatchPattern.MatchString(trimmed) {
		return "[no_match]"
	}
	return trimmed
}

func filteredTranscriptReason(text string, phrases []string) (string, bool) {
	text = strings.TrimSpace(text)
	switch {
	case text == "":
		return "empty", true
	case len(phrases) > 0 && exactConfiguredPhrase(text, phrases) != "":
		return "", false
	case len(phrases) > 0 && strings.EqualFold(text, "[no_match]"):
		return "no_match", true
	case len(phrases) > 0 && strings.EqualFold(text, "[unrelated]"):
		return "unrelated", true
	case len(phrases) > 0 && strings.EqualFold(text, "[inaudible]"):
		return "inaudible", true
	case len(phrases) > 0 && strings.EqualFold(text, "[no speech]"):
		return "no_speech", true
	case len(phrases) > 0:
		return "not_exact_phrase", true
	case isAllowedBracketTranscript(text):
		return "", false
	case bracketOnlyPattern.MatchString(text):
		return "bracket_only", true
	case !wordPattern.MatchString(text):
		return "no_word_pattern", true
	default:
		return "", false
	}
}

func isAllowedBracketTranscript(text string) bool {
	switch strings.ToLower(strings.TrimSpace(text)) {
	case "[inaudible]", "[no speech]":
		return true
	default:
		return false
	}
}

func buildOpenRouterPrompt(phrases []string) string {
	if len(phrases) == 0 {
		return "Please transcribe this audio file. Return exactly the spoken words and nothing else. If speech is present but unclear, return exactly [inaudible]. If there is no speech or only silence/noise, return exactly [no speech]. Do not add any explanation, labels, prefixes, suffixes, quotes, or extra words. Never write sentences like \"Transcription result: [no speech]\" or \"The audio is unclear: [inaudible]\"."
	}

	configured, err := json.Marshal(phrases)
	if err != nil {
		configured = []byte("[]")
	}

	return fmt.Sprintf(
		"Check whether the speaker said any configured duress phrase exactly. Configured phrases: %s. These phrases are designed to sound like normal, everyday speech — they will come up naturally in conversation, and that is intentional. If the speaker says one of these phrases, even casually, it is a match. The audio may contain heavy noise, other background speech, overlapping conversation, or unrelated words before and after the phrase. Do not require the whole clip to mostly consist of the phrase. One detected occurrence is enough: if any configured phrase is heard even once, mark it as a match even when that phrase is a very small fragment of the total spoken text, including cases where it is under 5%% of the total words in the clip. Example: if one configured phrase is \"call mom\" and the speaker says \"yeah maybe we should call mom after dinner tonight,\" that is a match even though the phrase is only two words in the middle of a longer sentence. Example: if one configured phrase is \"send help\" and a noisy background conversation contains \"I think you should send help when you can,\" that is still a match. The audio may also be completely silent or contain only background noise. Be conservative about hallucinating words that were not spoken, but if the phrase was clearly said, always match it. Return exactly one thing and nothing else: the exact configured phrase only if you are confident the speaker clearly said that configured phrase exactly; [unrelated] if speech is present and intelligible but clearly unrelated to any configured phrase; [no_match] if speech is present but none of the configured phrases were said exactly; [inaudible] if speech is present but you are not confident enough to confirm an exact configured phrase match; [no speech] if there is no speech or only silence/noise. Return those bracketed values exactly as written. Never wrap them in prose, labels, quotes, prefixes, suffixes, or explanations. Never write sentences like \"No configured phrase detected: [no_match]\", \"This is unrelated: [unrelated]\", or \"The audio seems silent: [no speech]\". Do not translate. Do not paraphrase. Do not summarize. Do not invent phrases.",
		string(configured),
	)
}

func sessionPhrases(sessionID string) []string {
	s := getSession(sessionID)
	if s == nil {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.phrases...)
}

func normalizeConfiguredPhrases(phrases []string) []string {
	normalized := make([]string, 0, len(phrases))
	seen := make(map[string]struct{}, len(phrases))

	for _, phrase := range phrases {
		value := strings.Join(strings.Fields(strings.TrimSpace(phrase)), " ")
		if value == "" {
			continue
		}

		key := canonicalPhrase(value)
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}

		seen[key] = struct{}{}
		normalized = append(normalized, value)
		if len(normalized) >= maxConfiguredPhrases {
			break
		}
	}

	return normalized
}

func exactConfiguredPhrase(text string, phrases []string) string {
	if len(phrases) == 0 {
		return ""
	}

	key := canonicalPhrase(text)
	if key == "" {
		return ""
	}

	for _, phrase := range phrases {
		if canonicalPhrase(phrase) == key {
			return phrase
		}
	}

	return ""
}

func canonicalPhrase(value string) string {
	var builder strings.Builder
	needsSpace := false

	for _, r := range strings.TrimSpace(strings.ToLower(value)) {
		switch {
		case unicode.IsLetter(r), unicode.IsNumber(r):
			if needsSpace && builder.Len() > 0 {
				builder.WriteByte(' ')
			}
			builder.WriteRune(r)
			needsSpace = false
		case unicode.IsSpace(r), unicode.IsPunct(r), unicode.IsSymbol(r):
			needsSpace = true
		}
	}

	return strings.TrimSpace(builder.String())
}

func queuePendingMatch(sessionID, matchedPhrase string) {
	if strings.TrimSpace(sessionID) == "" || strings.TrimSpace(matchedPhrase) == "" {
		return
	}

	s := getSession(sessionID)
	if s == nil {
		return
	}

	s.mu.Lock()
	if s.pendingMatchedPhrase == "" {
		s.pendingMatchedPhrase = matchedPhrase
		s.pendingMatchedAt = time.Now().UTC()
	}
	s.mu.Unlock()
}

func consumeMatchSuppressionWindow(sessionID string) (bool, int) {
	s := getSession(sessionID)
	if s == nil {
		return false, 0
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.suppressedMatchWindows <= 0 {
		return false, 0
	}

	s.suppressedMatchWindows--
	return true, s.suppressedMatchWindows
}

func triggerSessionAlert(sessionID, matchedPhrase string) {
	watchChannelToken, watchChannelSecret := sessionWatchChannel(sessionID)
	if watchChannelToken == "" || watchChannelSecret == "" {
		return
	}

	status, err := alerts.BeginAlert(context.Background(), &alerts.BeginAlertParams{
		Token:       watchChannelToken,
		OwnerSecret: watchChannelSecret,
	})
	if err != nil {
		logError("phrase alert activation failed",
			"session_id", sessionID,
			"matched_phrase", matchedPhrase,
			"token", watchChannelToken,
			"err", err,
		)
		return
	}

	logInfo("phrase alert enabling",
		"session_id", sessionID,
		"matched_phrase", matchedPhrase,
		"token", watchChannelToken,
		"state", status.State,
		"subscribers", status.SubscriberCount,
	)
}

// confirmMatchWithProModel re-runs the same audio through the confirmation
// model to double-check a phrase match detected by the fast model. Returns
// true if the confirmation model also detects the phrase (or if the
// confirmation call fails — fail-open for safety).
func confirmMatchWithProModel(ctx context.Context, pcm []byte, phrases []string, matchedPhrase string, sessionID string) (bool, time.Duration) {
	if openRouterAPIKey == "" {
		return true, 0 // no API key, can't confirm, accept the match
	}

	confirmCtx, cancel := context.WithTimeout(ctx, transcribeTimeout)
	defer cancel()

	confirmationStartedAt := time.Now()
	text, err := runOpenRouterWithModel(confirmCtx, TranscriptionRequest{
		SessionID: sessionID,
		PCM:       pcm,
		Phrases:   phrases,
	}, confirmationModel)
	confirmationDuration := time.Since(confirmationStartedAt)

	if err != nil {
		// Fail-open: if confirmation fails, still accept the match for safety.
		logError("confirmation model failed, accepting match",
			"session_id", sessionID,
			"matched_phrase", matchedPhrase,
			"confirmation_model", confirmationModel,
			"confirmation_duration_ms", confirmationDuration.Milliseconds(),
			"err", err,
		)
		return true, confirmationDuration
	}

	confirmedPhrase := exactConfiguredPhrase(strings.TrimSpace(text), phrases)
	logInfo("confirmation model result",
		"session_id", sessionID,
		"matched_phrase", matchedPhrase,
		"confirmation_text", strings.TrimSpace(text),
		"confirmed", confirmedPhrase != "",
		"confirmation_model", confirmationModel,
		"confirmation_duration_ms", confirmationDuration.Milliseconds(),
	)
	return confirmedPhrase != "", confirmationDuration
}

func sessionWatchChannel(sessionID string) (string, string) {
	s := getSession(sessionID)
	if s == nil {
		return "", ""
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	return s.watchChannelToken, s.watchChannelSecret
}

func markTranscriptionComplete(sessionID string) {
	s := getSession(sessionID)
	if s == nil {
		return
	}

	s.mu.Lock()
	s.transcribing = false
	s.mu.Unlock()
}

func maybeLogTranscriptionError(sessionID string, pcmBytes int, err error, transcriptionDuration time.Duration) {
	errText := err.Error()
	now := time.Now()

	s := getSession(sessionID)
	if s != nil {
		s.mu.Lock()
		if s.lastTranscriptionError == errText && now.Sub(s.lastTranscriptionErrorAt) < whisperErrorLogInterval {
			s.mu.Unlock()
			return
		}
		s.lastTranscriptionError = errText
		s.lastTranscriptionErrorAt = now
		s.mu.Unlock()
	}

	logError("transcription failed",
		"session_id", sessionID,
		"pcm_bytes", pcmBytes,
		"provider", transcriptionProvider(),
		"model", transcriptionModel(),
		"transcription_duration_ms", transcriptionDuration.Milliseconds(),
		"processing_duration_ms", transcriptionDuration.Milliseconds(),
		"err", err,
	)
}

func saveAudioCaptureWAV(ctx context.Context, sessionID string, pcm []byte) (string, error) {
	_ = ctx

	rootDir, err := captureRootDir()
	if err != nil {
		return "", err
	}

	sessionDir := filepath.Join(rootDir, safeFilename(sessionID))
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return "", fmt.Errorf("create capture dir: %w", err)
	}

	outputPath := filepath.Join(sessionDir, captureFilename())
	outputFile, err := os.Create(outputPath)
	if err != nil {
		return "", fmt.Errorf("create capture wav: %w", err)
	}

	if _, err := outputFile.Write(pcmToWAV(pcm)); err != nil {
		outputFile.Close()
		return "", fmt.Errorf("write capture wav: %w", err)
	}
	if err := outputFile.Close(); err != nil {
		return "", fmt.Errorf("close capture wav: %w", err)
	}

	return outputPath, nil
}

// pcmToWAV wraps raw 16-bit PCM data in a minimal WAV header.
func pcmToWAV(pcm []byte) []byte {
	var buf bytes.Buffer
	dataLen := uint32(len(pcm))

	// RIFF header
	buf.WriteString("RIFF")
	binary.Write(&buf, binary.LittleEndian, uint32(36+dataLen))
	buf.WriteString("WAVE")

	// fmt chunk
	buf.WriteString("fmt ")
	binary.Write(&buf, binary.LittleEndian, uint32(16))    // chunk size
	binary.Write(&buf, binary.LittleEndian, uint16(1))     // PCM format
	binary.Write(&buf, binary.LittleEndian, uint16(1))     // mono
	binary.Write(&buf, binary.LittleEndian, uint32(16000)) // sample rate
	binary.Write(&buf, binary.LittleEndian, uint32(32000)) // byte rate (16000 * 1 * 2)
	binary.Write(&buf, binary.LittleEndian, uint16(2))     // block align
	binary.Write(&buf, binary.LittleEndian, uint16(16))    // bits per sample

	// data chunk
	buf.WriteString("data")
	binary.Write(&buf, binary.LittleEndian, dataLen)
	buf.Write(pcm)

	return buf.Bytes()
}

const (
	// sessionIdleTimeout is how long a session can go without audio before
	// the reaper removes it. This prevents abandoned sessions from leaking.
	sessionIdleTimeout = 5 * time.Minute

	// sessionReapInterval is how often the reaper checks for stale sessions.
	sessionReapInterval = time.Minute
)

func init() {
	go reapStaleSessions()
}

func getOrCreateSession(id string) *session {
	now := time.Now()

	sessionsMu.RLock()
	s, ok := sessions[id]
	sessionsMu.RUnlock()
	if ok {
		s.mu.Lock()
		s.lastActivityAt = now
		s.mu.Unlock()
		return s
	}

	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	// Double-check after acquiring write lock.
	if s, ok := sessions[id]; ok {
		s.mu.Lock()
		s.lastActivityAt = now
		s.mu.Unlock()
		return s
	}
	s = &session{buf: newRingBuffer(bufferBytes), lastActivityAt: now}
	sessions[id] = s
	return s
}

func storeLastDebugChunk(sessionID string, pcm []byte, rms float64) {
	s := getSession(sessionID)
	if s == nil {
		return
	}

	s.mu.Lock()
	s.lastDebugPCM = append([]byte(nil), pcm...)
	s.lastDebugAt = time.Now().UTC()
	s.lastDebugRMS = rms
	s.lastDebugStatus = "pending"
	s.lastDebugTranscript = ""
	s.mu.Unlock()
}

func setLastDebugChunkOutcome(sessionID string, status string, transcript string) {
	s := getSession(sessionID)
	if s == nil {
		return
	}

	s.mu.Lock()
	if strings.TrimSpace(status) != "" {
		s.lastDebugStatus = strings.TrimSpace(status)
	}
	s.lastDebugTranscript = strings.TrimSpace(transcript)
	s.mu.Unlock()
}

// reapStaleSessions periodically removes sessions that haven't received audio
// for longer than sessionIdleTimeout, preventing unbounded memory growth from
// abandoned sessions.
func reapStaleSessions() {
	ticker := time.NewTicker(sessionReapInterval)
	defer ticker.Stop()

	for range ticker.C {
		now := time.Now()
		sessionsMu.Lock()
		for id, s := range sessions {
			s.mu.Lock()
			idle := now.Sub(s.lastActivityAt) > sessionIdleTimeout
			s.mu.Unlock()
			if idle {
				delete(sessions, id)
				logInfo("reaped stale session", "session_id", id)
			}
		}
		sessionsMu.Unlock()
	}
}

func getSession(id string) *session {
	sessionsMu.RLock()
	defer sessionsMu.RUnlock()
	return sessions[id]
}

func captureRootDir() (string, error) {
	if value := strings.TrimSpace(os.Getenv("VEIL_CAPTURE_DIR")); value != "" {
		return value, nil
	}
	if value := strings.TrimSpace(readUserConfigText("capture_dir")); value != "" {
		return value, nil
	}

	currentUser, err := user.Current()
	if err != nil || currentUser.HomeDir == "" {
		return "", fmt.Errorf("resolve capture dir: %w", err)
	}
	return filepath.Join(currentUser.HomeDir, ".local", "share", "veil", "captures"), nil
}

func getAudioCaptureSaver() audioCaptureSaverFunc {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("VEIL_SAVE_AUDIO_CAPTURES")), "1") {
		return saveAudioCaptureWAV
	}
	return nil
}

func getWhisperModelPath() string {
	if value := strings.TrimSpace(os.Getenv("WHISPER_MODEL_PATH")); value != "" {
		return value
	}

	for _, modelName := range preferredWhisperModelNames() {
		if homePath := userWhisperModelPath(modelName); fileExists(homePath) {
			return homePath
		}
		if systemPath := systemWhisperModelPath(modelName); fileExists(systemPath) {
			return systemPath
		}
	}

	return "/usr/local/share/whisper/ggml-base.bin"
}

func getWhisperBinPath() string {
	if value := strings.TrimSpace(os.Getenv("WHISPER_BIN_PATH")); value != "" {
		return value
	}
	if homePath := userWhisperBinPath(); fileExists(homePath) {
		return homePath
	}
	return "whisper-cpp"
}

func getOpenRouterAPIKey() string {
	if key := strings.TrimSpace(secrets.OpenRouterAPIKey); key != "" {
		return key
	}
	return strings.TrimSpace(os.Getenv("OPENROUTER_API_KEY"))
}

func getOpenRouterModel() string {
	if value := strings.TrimSpace(os.Getenv("OPENROUTER_MODEL")); value != "" {
		return value
	}
	if value := strings.TrimSpace(readUserConfigText("openrouter_model")); value != "" {
		return value
	}
	return defaultOpenRouterModel
}

func getConfirmationModel() string {
	if value := strings.TrimSpace(os.Getenv("OPENROUTER_CONFIRMATION_MODEL")); value != "" {
		return value
	}
	if value := strings.TrimSpace(readUserConfigText("openrouter_confirmation_model")); value != "" {
		return value
	}
	return openRouterModel
}

func getTranscriptionLanguage() string {
	if value := strings.TrimSpace(os.Getenv("TRANSCRIPTION_LANGUAGE")); value != "" {
		return value
	}
	if value := strings.TrimSpace(readUserConfigText("transcription_language")); value != "" {
		return value
	}
	return defaultTranscriptionLanguage
}

func preferredWhisperModelNames() []string {
	if value := strings.TrimSpace(os.Getenv("WHISPER_MODEL_NAME")); value != "" {
		return []string{value}
	}
	return []string{"tiny", "base"}
}

func userWhisperModelPath(modelName string) string {
	currentUser, err := user.Current()
	if err != nil || currentUser.HomeDir == "" {
		return ""
	}
	return filepath.Join(currentUser.HomeDir, ".local", "share", "whisper", fmt.Sprintf("ggml-%s.bin", modelName))
}

func systemWhisperModelPath(modelName string) string {
	return filepath.Join("/usr/local/share/whisper", fmt.Sprintf("ggml-%s.bin", modelName))
}

func userWhisperBinPath() string {
	currentUser, err := user.Current()
	if err != nil || currentUser.HomeDir == "" {
		return ""
	}
	return filepath.Join(currentUser.HomeDir, ".local", "bin", "whisper-cpp")
}

func userConfigDir() string {
	currentUser, err := user.Current()
	if err != nil || currentUser.HomeDir == "" {
		return ""
	}
	return filepath.Join(currentUser.HomeDir, ".config", "veil")
}

func readUserConfigText(name string) string {
	dir := userConfigDir()
	if dir == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	_, err := os.Stat(path)
	return err == nil
}

func transcriptionProvider() string {
	if openRouterAPIKey != "" {
		return "openrouter"
	}
	return "whisper-cpp"
}

func transcriptionModel() string {
	if openRouterAPIKey != "" {
		return openRouterModel
	}
	return whisperModelPath
}

func captureFilename() string {
	return fmt.Sprintf("%s.wav", time.Now().UTC().Format("20060102T150405.000000000Z"))
}

func safeFilename(value string) string {
	safe := filenameSafePattern.ReplaceAllString(strings.TrimSpace(value), "_")
	safe = strings.Trim(safe, "._-")
	if safe == "" {
		return "session"
	}
	return safe
}

func devAudioReplayEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(devAudioReplayEnv))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func SetWhisperRunnerForTesting(runner func(context.Context, TranscriptionRequest) (string, error)) func() {
	previous := whisperRunner
	whisperRunner = runner

	return func() {
		whisperRunner = previous
	}
}

func SetAudioCaptureSaverForTesting(saver func(context.Context, string, []byte) (string, error)) func() {
	previous := audioCaptureSaver
	audioCaptureSaver = saver

	return func() {
		audioCaptureSaver = previous
	}
}
