package stt

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPcmToWAV_Header(t *testing.T) {
	pcm := make([]byte, 100)
	wav := pcmToWAV(pcm)

	// WAV header is 44 bytes.
	if len(wav) != 44+len(pcm) {
		t.Fatalf("expected %d bytes, got %d", 44+len(pcm), len(wav))
	}

	// Check RIFF header.
	if string(wav[0:4]) != "RIFF" {
		t.Fatalf("expected RIFF, got %q", wav[0:4])
	}

	// Check WAVE format.
	if string(wav[8:12]) != "WAVE" {
		t.Fatalf("expected WAVE, got %q", wav[8:12])
	}

	// Check fmt chunk.
	if string(wav[12:16]) != "fmt " {
		t.Fatalf("expected 'fmt ', got %q", wav[12:16])
	}

	// Check data chunk.
	if string(wav[36:40]) != "data" {
		t.Fatalf("expected 'data', got %q", wav[36:40])
	}

	// Check data length field matches PCM length.
	dataLen := binary.LittleEndian.Uint32(wav[40:44])
	if dataLen != uint32(len(pcm)) {
		t.Fatalf("expected data length %d, got %d", len(pcm), dataLen)
	}

	// Check file size field = 36 + data length.
	fileSize := binary.LittleEndian.Uint32(wav[4:8])
	if fileSize != uint32(36+len(pcm)) {
		t.Fatalf("expected file size %d, got %d", 36+len(pcm), fileSize)
	}
}

func TestPcmToWAV_AudioParams(t *testing.T) {
	pcm := make([]byte, 64)
	wav := pcmToWAV(pcm)

	r := bytes.NewReader(wav[20:36])

	var format, channels uint16
	var sampleRate, byteRate uint32
	var blockAlign, bitsPerSample uint16

	binary.Read(r, binary.LittleEndian, &format)
	binary.Read(r, binary.LittleEndian, &channels)
	binary.Read(r, binary.LittleEndian, &sampleRate)
	binary.Read(r, binary.LittleEndian, &byteRate)
	binary.Read(r, binary.LittleEndian, &blockAlign)
	binary.Read(r, binary.LittleEndian, &bitsPerSample)

	if format != 1 {
		t.Errorf("expected PCM format (1), got %d", format)
	}
	if channels != 1 {
		t.Errorf("expected 1 channel, got %d", channels)
	}
	if sampleRate != 16000 {
		t.Errorf("expected 16000 Hz, got %d", sampleRate)
	}
	if byteRate != 32000 {
		t.Errorf("expected byte rate 32000, got %d", byteRate)
	}
	if blockAlign != 2 {
		t.Errorf("expected block align 2, got %d", blockAlign)
	}
	if bitsPerSample != 16 {
		t.Errorf("expected 16 bits per sample, got %d", bitsPerSample)
	}
}

func TestPcmToWAV_DataPreserved(t *testing.T) {
	pcm := []byte{0xDE, 0xAD, 0xBE, 0xEF}
	wav := pcmToWAV(pcm)

	data := wav[44:]
	if !bytes.Equal(data, pcm) {
		t.Fatalf("expected PCM data preserved, got %v", data)
	}
}

func TestPcmToWAV_EmptyInput(t *testing.T) {
	wav := pcmToWAV([]byte{})

	if len(wav) != 44 {
		t.Fatalf("expected 44 byte header for empty PCM, got %d", len(wav))
	}

	dataLen := binary.LittleEndian.Uint32(wav[40:44])
	if dataLen != 0 {
		t.Fatalf("expected data length 0, got %d", dataLen)
	}
}

func TestSessionLifecycle(t *testing.T) {
	// Clean up global state.
	sessionsMu.Lock()
	sessions = make(map[string]*session)
	sessionsMu.Unlock()

	id := "test-session-1"

	// Session shouldn't exist yet.
	if s := getSession(id); s != nil {
		t.Fatal("expected nil session before creation")
	}

	// Create session via getOrCreate.
	s := getOrCreateSession(id)
	if s == nil {
		t.Fatal("expected non-nil session")
	}
	if s.buf.Len() != 0 {
		t.Fatal("expected empty buffer")
	}

	// Write some data.
	s.mu.Lock()
	s.buf.Write([]byte{1, 2, 3})
	s.mu.Unlock()

	// Retrieve same session.
	s2 := getOrCreateSession(id)
	if s2 != s {
		t.Fatal("expected same session instance")
	}
	if s2.buf.Len() != 3 {
		t.Fatalf("expected len 3, got %d", s2.buf.Len())
	}

	// Clean up.
	sessionsMu.Lock()
	delete(sessions, id)
	sessionsMu.Unlock()
}

func TestGetOrCreateSession_DoubleCheck(t *testing.T) {
	sessionsMu.Lock()
	sessions = make(map[string]*session)
	sessionsMu.Unlock()

	id := "test-double-check"

	// Concurrent-safe: calling twice should return the same instance.
	s1 := getOrCreateSession(id)
	s2 := getOrCreateSession(id)
	if s1 != s2 {
		t.Fatal("expected same session from double getOrCreate")
	}

	sessionsMu.Lock()
	delete(sessions, id)
	sessionsMu.Unlock()
}

func TestBufferBytesConstant(t *testing.T) {
	// 9 seconds * 16000 samples/s * 2 bytes/sample = 288,000.
	if bufferBytes != 288000 {
		t.Fatalf("expected bufferBytes=288000, got %d", bufferBytes)
	}
}

func TestTranscriptionWindowOverlapsSchedule(t *testing.T) {
	if bufferDuration != 9*time.Second {
		t.Fatalf("expected bufferDuration=9s, got %s", bufferDuration)
	}
	if transcribeInterval != 6*time.Second {
		t.Fatalf("expected transcribeInterval=6s, got %s", transcribeInterval)
	}
	if transcribeInterval >= bufferDuration {
		t.Fatalf("expected transcribeInterval %s to be shorter than bufferDuration %s", transcribeInterval, bufferDuration)
	}
}

func TestPushAudio_AutoTranscribesBufferedAudio(t *testing.T) {
	resetSessionsForTesting()

	transcribed := make(chan []byte, 1)
	restore := SetWhisperRunnerForTesting(func(ctx context.Context, req TranscriptionRequest) (string, error) {
		transcribed <- append([]byte(nil), req.PCM...)
		return "hello world", nil
	})
	defer restore()
	restoreCapture := SetAudioCaptureSaverForTesting(func(ctx context.Context, sessionID string, pcm []byte) (string, error) {
		return "", nil
	})
	defer restoreCapture()

	pcm := bytes.Repeat([]byte{1, 2}, minTranscribeBytes/2)
	if _, err := PushAudio(context.Background(), &PushAudioParams{
		SessionID: "auto-transcribe-session",
		PCM16:     pcm,
	}); err != nil {
		t.Fatalf("push audio: %v", err)
	}

	select {
	case got := <-transcribed:
		if len(got) != len(pcm) {
			t.Fatalf("expected %d pcm bytes, got %d", len(pcm), len(got))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected background whisper transcription to run")
	}
}

func TestPushAudio_AutoTranscribeIsRateLimited(t *testing.T) {
	resetSessionsForTesting()

	var calls atomic.Int32
	restore := SetWhisperRunnerForTesting(func(ctx context.Context, req TranscriptionRequest) (string, error) {
		calls.Add(1)
		return "ok", nil
	})
	defer restore()
	restoreCapture := SetAudioCaptureSaverForTesting(func(ctx context.Context, sessionID string, pcm []byte) (string, error) {
		return "", nil
	})
	defer restoreCapture()

	pcm := bytes.Repeat([]byte{1, 2}, minTranscribeBytes/2)
	sessionID := "rate-limited-session"

	if _, err := PushAudio(context.Background(), &PushAudioParams{
		SessionID: sessionID,
		PCM16:     pcm,
	}); err != nil {
		t.Fatalf("first push audio: %v", err)
	}

	waitForCalls(t, &calls, 1)

	if _, err := PushAudio(context.Background(), &PushAudioParams{
		SessionID: sessionID,
		PCM16:     pcm,
	}); err != nil {
		t.Fatalf("second push audio: %v", err)
	}

	time.Sleep(200 * time.Millisecond)
	if got := calls.Load(); got != 1 {
		t.Fatalf("expected one whisper invocation within rate limit window, got %d", got)
	}
}

func TestLastDebugChunkReturnsCapturedWAV(t *testing.T) {
	resetSessionsForTesting()
	t.Setenv(devAudioReplayEnv, "1")

	sessionID := "debug-chunk-session"
	getOrCreateSession(sessionID)

	pcm := bytes.Repeat([]byte{0x34, 0x12}, 320)
	storeLastDebugChunk(sessionID, pcm, 123.8)
	setLastDebugChunkOutcome(sessionID, "transcribed", "call my sister")

	resp, err := LastDebugChunk(context.Background(), &LastDebugChunkParams{SessionID: sessionID})
	if err != nil {
		t.Fatalf("last debug chunk: %v", err)
	}
	if !resp.Available {
		t.Fatal("expected debug chunk to be available")
	}
	if resp.PCMBytes != len(pcm) {
		t.Fatalf("expected %d pcm bytes, got %d", len(pcm), resp.PCMBytes)
	}
	if resp.RMS != 124 {
		t.Fatalf("expected rounded rms 124, got %d", resp.RMS)
	}
	if resp.Status != "transcribed" {
		t.Fatalf("expected transcribed status, got %q", resp.Status)
	}
	if resp.Transcript != "call my sister" {
		t.Fatalf("expected transcript preserved, got %q", resp.Transcript)
	}

	wav, err := base64.StdEncoding.DecodeString(resp.WAVBase64)
	if err != nil {
		t.Fatalf("decode wav: %v", err)
	}
	if string(wav[:4]) != "RIFF" {
		t.Fatalf("expected wav header, got %q", wav[:4])
	}
	if !bytes.Equal(wav[44:], pcm) {
		t.Fatal("expected wav payload to preserve pcm")
	}
}

func TestFilteredTranscriptReason_AllowsNoSpeechSentinels(t *testing.T) {
	cases := []string{
		"[inaudible]",
		"[no speech]",
	}

	for _, input := range cases {
		if reason, filtered := filteredTranscriptReason(input, nil); filtered {
			t.Fatalf("expected %q to pass filter, got reason %q", input, reason)
		}
	}
}

func TestFilteredTranscriptReason_FiltersOtherBracketTags(t *testing.T) {
	cases := []string{
		"[laughter]",
		"[music]",
		"[BLANK_AUDIO]",
	}

	for _, input := range cases {
		if reason, filtered := filteredTranscriptReason(input, nil); !filtered || reason != "bracket_only" {
			t.Fatalf("expected %q to be filtered as bracket_only, got filtered=%v reason=%q", input, filtered, reason)
		}
	}
}

func TestNormalizeTranscriptOutput_CollapsesVerboseSentinels(t *testing.T) {
	cases := []struct {
		name    string
		input   string
		phrases []string
		want    string
	}{
		{
			name:  "no speech wrapped in prose",
			input: "Transcription result: [no speech]",
			want:  "[no speech]",
		},
		{
			name:  "inaudible wrapped in prose",
			input: "The audio is unclear: [inaudible]",
			want:  "[inaudible]",
		},
		{
			name:    "no match wrapped in prose",
			input:   "No configured phrase detected: [no_match]",
			phrases: []string{"call my sister"},
			want:    "[no_match]",
		},
		{
			name:    "unrelated wrapped in prose",
			input:   "This is unrelated: [unrelated]",
			phrases: []string{"call my sister"},
			want:    "[unrelated]",
		},
	}

	for _, tc := range cases {
		if got := normalizeTranscriptOutput(tc.input, tc.phrases); got != tc.want {
			t.Fatalf("%s: expected %q, got %q", tc.name, tc.want, got)
		}
	}
}

func TestNormalizeConfiguredPhrases_DeduplicatesAndTrims(t *testing.T) {
	got := normalizeConfiguredPhrases([]string{
		"  call my sister  ",
		"call my sister",
		"",
		"Need help now",
	})

	want := []string{
		"call my sister",
		"Need help now",
	}

	if len(got) != len(want) {
		t.Fatalf("expected %d phrases, got %d: %#v", len(want), len(got), got)
	}

	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("expected phrase %d to be %q, got %q", i, want[i], got[i])
		}
	}
}

func TestExactConfiguredPhrase_MatchesIgnoringCaseAndPunctuation(t *testing.T) {
	got := exactConfiguredPhrase("CALL my sister!", []string{
		"call my sister",
		"need help now",
	})

	if got != "call my sister" {
		t.Fatalf("expected exact configured phrase match, got %q", got)
	}
}

func TestFilteredTranscriptReason_AllowsConfiguredPhraseMatches(t *testing.T) {
	if reason, filtered := filteredTranscriptReason("Call my sister!", []string{"call my sister"}); filtered {
		t.Fatalf("expected configured phrase match to pass, got filtered=%v reason=%q", filtered, reason)
	}
}

func TestFilteredTranscriptReason_FiltersNonMatchesWhenPhrasesConfigured(t *testing.T) {
	if reason, filtered := filteredTranscriptReason("[no_match]", []string{"call my sister"}); !filtered || reason != "no_match" {
		t.Fatalf("expected [no_match] to be filtered, got filtered=%v reason=%q", filtered, reason)
	}
	if reason, filtered := filteredTranscriptReason("[unrelated]", []string{"call my sister"}); !filtered || reason != "unrelated" {
		t.Fatalf("expected [unrelated] to be filtered, got filtered=%v reason=%q", filtered, reason)
	}

	if reason, filtered := filteredTranscriptReason("close enough but not exact", []string{"call my sister"}); !filtered || reason != "not_exact_phrase" {
		t.Fatalf("expected non-match phrase to be filtered, got filtered=%v reason=%q", filtered, reason)
	}
}

func TestBuildOpenRouterPrompt_HandlesNoiseAndTinyPhraseShare(t *testing.T) {
	prompt := buildOpenRouterPrompt([]string{"call my sister"})

	for _, snippet := range []string{
		"heavy noise, other background speech, overlapping conversation",
		"One detected occurrence is enough",
		"under 5% of the total words in the clip",
		"yeah maybe we should call mom after dinner tonight",
		"I think you should send help when you can",
		"Return those bracketed values exactly as written",
		"Never write sentences like \"No configured phrase detected: [no_match]\"",
		"[unrelated] if speech is present and intelligible but clearly unrelated to any configured phrase",
		"\"This is unrelated: [unrelated]\"",
	} {
		if !strings.Contains(prompt, snippet) {
			t.Fatalf("expected prompt to include %q, got %q", snippet, prompt)
		}
	}
}

func TestBuildOpenRouterPrompt_NoPhraseModeRequiresExactNoSpeechSentinel(t *testing.T) {
	prompt := buildOpenRouterPrompt(nil)

	for _, snippet := range []string{
		"return exactly [no speech]",
		"Never write sentences like \"Transcription result: [no speech]\"",
		"Return exactly the spoken words and nothing else",
	} {
		if !strings.Contains(prompt, snippet) {
			t.Fatalf("expected prompt to include %q, got %q", snippet, prompt)
		}
	}
}

func TestBuildOpenRouterPayload_UsesSnakeCaseInputAudioOnly(t *testing.T) {
	body, err := buildOpenRouterPayload("openai/gpt-audio-mini", TranscriptionRequest{
		SessionID: "payload-shape-session",
		PCM:       bytes.Repeat([]byte{1, 2}, 32),
		Phrases:   []string{"call my sister"},
	})
	if err != nil {
		t.Fatalf("build payload: %v", err)
	}

	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}

	messages, ok := parsed["messages"].([]any)
	if !ok || len(messages) != 2 {
		t.Fatalf("expected two messages, got %#v", parsed["messages"])
	}

	systemMessage, ok := messages[0].(map[string]any)
	if !ok {
		t.Fatalf("expected system message object, got %#v", messages[0])
	}
	if role, _ := systemMessage["role"].(string); role != "system" {
		t.Fatalf("expected first message role=system, got %#v", systemMessage["role"])
	}
	systemContent, _ := systemMessage["content"].(string)
	if !strings.Contains(systemContent, "Return exactly one thing and nothing else") {
		t.Fatalf("expected strict system prompt, got %q", systemContent)
	}

	message, ok := messages[1].(map[string]any)
	if !ok {
		t.Fatalf("expected user message object, got %#v", messages[1])
	}
	if role, _ := message["role"].(string); role != "user" {
		t.Fatalf("expected second message role=user, got %#v", message["role"])
	}

	content, ok := message["content"].([]any)
	if !ok || len(content) != 2 {
		t.Fatalf("expected two content items, got %#v", message["content"])
	}

	audioItem, ok := content[1].(map[string]any)
	if !ok {
		t.Fatalf("expected audio content object, got %#v", content[1])
	}

	if _, exists := audioItem["inputAudio"]; exists {
		t.Fatalf("expected camelCase inputAudio to be absent, got %#v", audioItem["inputAudio"])
	}

	audioPayload, ok := audioItem["input_audio"].(map[string]any)
	if !ok {
		t.Fatalf("expected snake_case input_audio object, got %#v", audioItem["input_audio"])
	}

	if format, _ := audioPayload["format"].(string); format != "wav" {
		t.Fatalf("expected wav format, got %#v", audioPayload["format"])
	}
	if data, _ := audioPayload["data"].(string); strings.TrimSpace(data) == "" {
		t.Fatal("expected base64 audio data to be present")
	}
}

func TestConsumeMatch_ReturnsPendingExactPhraseOnce(t *testing.T) {
	resetSessionsForTesting()

	restore := SetWhisperRunnerForTesting(func(ctx context.Context, req TranscriptionRequest) (string, error) {
		return "call my sister", nil
	})
	defer restore()
	restoreCapture := SetAudioCaptureSaverForTesting(func(ctx context.Context, sessionID string, pcm []byte) (string, error) {
		return "", nil
	})
	defer restoreCapture()

	sessionID := "consume-match-session"
	if err := ConfigureSession(sessionID, []string{"call my sister"}, "", ""); err != nil {
		t.Fatalf("configure session: %v", err)
	}

	got, err := transcribePCM(context.Background(), sessionID, bytes.Repeat([]byte{1, 2}, minTranscribeBytes/2), "")
	if err != nil {
		t.Fatalf("transcribe pcm: %v", err)
	}
	if got != "call my sister" {
		t.Fatalf("expected exact matched phrase, got %q", got)
	}

	first, err := ConsumeMatch(context.Background(), &ConsumeMatchParams{SessionID: sessionID})
	if err != nil {
		t.Fatalf("consume first match: %v", err)
	}
	if !first.Matched {
		t.Fatal("expected first consume to return a pending match")
	}
	if first.MatchedPhrase != "call my sister" {
		t.Fatalf("expected matched phrase %q, got %q", "call my sister", first.MatchedPhrase)
	}
	if first.DetectedAt == nil || first.DetectedAt.IsZero() {
		t.Fatal("expected detected_at to be populated")
	}

	second, err := ConsumeMatch(context.Background(), &ConsumeMatchParams{SessionID: sessionID})
	if err != nil {
		t.Fatalf("consume second match: %v", err)
	}
	if second.Matched {
		t.Fatalf("expected second consume to be empty, got %+v", second)
	}
}

func TestSnoozeMatch_SuppressesNextThreeExactMatchWindows(t *testing.T) {
	resetSessionsForTesting()

	restore := SetWhisperRunnerForTesting(func(ctx context.Context, req TranscriptionRequest) (string, error) {
		return "call my sister", nil
	})
	defer restore()
	restoreCapture := SetAudioCaptureSaverForTesting(func(ctx context.Context, sessionID string, pcm []byte) (string, error) {
		return "", nil
	})
	defer restoreCapture()

	sessionID := "snooze-match-session"
	if err := ConfigureSession(sessionID, []string{"call my sister"}, "", ""); err != nil {
		t.Fatalf("configure session: %v", err)
	}

	if _, err := SnoozeMatch(context.Background(), &SnoozeMatchParams{SessionID: sessionID}); err != nil {
		t.Fatalf("snooze match: %v", err)
	}

	for i := 0; i < matchSnoozeDefaultWindows; i++ {
		got, err := transcribePCM(context.Background(), sessionID, bytes.Repeat([]byte{1, 2}, minTranscribeBytes/2), "")
		if err != nil {
			t.Fatalf("transcribe pcm window %d: %v", i+1, err)
		}
		if got != "" {
			t.Fatalf("expected snoozed window %d to suppress exact match, got %q", i+1, got)
		}

		consumed, err := ConsumeMatch(context.Background(), &ConsumeMatchParams{SessionID: sessionID})
		if err != nil {
			t.Fatalf("consume snoozed window %d: %v", i+1, err)
		}
		if consumed.Matched {
			t.Fatalf("expected no queued match during snooze window %d, got %+v", i+1, consumed)
		}
	}

	got, err := transcribePCM(context.Background(), sessionID, bytes.Repeat([]byte{1, 2}, minTranscribeBytes/2), "")
	if err != nil {
		t.Fatalf("transcribe pcm after snooze: %v", err)
	}
	if got != "call my sister" {
		t.Fatalf("expected exact match after snooze expired, got %q", got)
	}
}

func resetSessionsForTesting() {
	sessionsMu.Lock()
	sessions = make(map[string]*session)
	sessionsMu.Unlock()
}

func waitForCalls(t *testing.T, calls *atomic.Int32, want int32) {
	t.Helper()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if calls.Load() >= want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}

	t.Fatalf("timed out waiting for %d whisper calls, got %d", want, calls.Load())
}
