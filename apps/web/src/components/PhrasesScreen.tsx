"use client";

import { useState } from "react";
import { useVeilStore } from "@/lib/store";

export function PhrasesScreen() {
  const { duressPhrases, addPhrase, removePhrase, setScreen, isSetupComplete } = useVeilStore();
  const [input, setInput] = useState("");

  const handleAdd = () => {
    const trimmed = input.trim();
    if (trimmed.length < 3 || duressPhrases.length >= 5) return;
    addPhrase(trimmed);
    setInput("");
  };

  const canContinue = isSetupComplete || duressPhrases.length >= 2;
  const backScreen = isSetupComplete ? "settings" : "privacy";
  const nextScreen = isSetupComplete ? "settings" : "share";
  const nextLabel = isSetupComplete ? "Done" : "Continue";

  return (
    <div
      className="screen px-5 sm:px-8"
      style={{
        paddingTop: "max(2.5vh, 16px)",
        paddingBottom: "max(2vh, 14px)",
      }}
    >
      <div className="max-w-[480px] w-full mx-auto flex flex-col flex-1">
        {/* Header */}
        <div className="fade-up stagger-1" style={{ marginBottom: "clamp(16px, 2.8vh, 24px)" }}>
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontStyle: "italic",
              fontSize: "clamp(28px, 7vw, 34px)",
              color: "var(--color-text)",
              marginBottom: "10px",
            }}
          >
            Duress Phrases
          </h2>
          <p className="text-[13px] text-text-secondary leading-relaxed">
            Choose phrases you can say naturally in conversation. Stored on this device, sent to the server while armed
            for matching.
          </p>
        </div>

        {/* Input */}
        <div className="fade-up stagger-2 flex gap-2.5" style={{ marginBottom: "8px" }}>
          <input
            type="text"
            className="veil-input flex-1"
            placeholder="e.g., I need to call my sister"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            maxLength={100}
          />
          <button
            className="btn-primary"
            onClick={handleAdd}
            disabled={input.trim().length < 3 || duressPhrases.length >= 5}
            style={{ padding: "12px 18px" }}
          >
            Add
          </button>
        </div>

        {/* Counter */}
        <div
          className="fade-up stagger-2 flex items-center justify-between"
          style={{ marginBottom: "clamp(12px, 2vh, 18px)" }}
        >
          <span className="text-xs text-text-muted">{duressPhrases.length}/5 phrases</span>
          {duressPhrases.length < 2 && <span className="text-xs text-warning">Minimum 2 required</span>}
        </div>

        {/* Phrase list */}
        <div
          className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-y-auto"
          style={{ marginBottom: "clamp(16px, 2.8vh, 24px)" }}
        >
          {duressPhrases.length === 0 && (
            <p
              className="text-center"
              style={{
                padding: "32px 0",
                color: "var(--color-text-muted)",
                fontSize: "13px",
              }}
            >
              No phrases added yet
            </p>
          )}
          {duressPhrases.map((phrase, i) => (
            <div
              key={phrase.id}
              className="flex items-center justify-between gap-3"
              style={{
                padding: "12px 14px",
                background: "var(--color-card)",
                border: "1px solid var(--color-border)",
                borderRadius: "10px",
                animation: `fadeUp 0.4s cubic-bezier(0.16, 1, 0.3, 1) ${i * 0.05}s both`,
              }}
            >
              <div className="flex-1 min-w-0">
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "10px",
                    color: "var(--color-text-muted)",
                  }}
                >
                  {String(i + 1).padStart(2, "0")}
                </span>
                <p className="text-sm text-text truncate mt-0.5">{phrase.phrase}</p>
              </div>
              <button
                onClick={() => removePhrase(phrase.id)}
                className="flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-danger transition-colors"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          ))}
        </div>

        {/* Navigation */}
        <div className="fade-up stagger-4 flex gap-3">
          <button className="btn-secondary flex-1" onClick={() => setScreen(backScreen)}>
            Back
          </button>
          <button className="btn-primary flex-2" onClick={() => setScreen(nextScreen)} disabled={!canContinue}>
            {nextLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
