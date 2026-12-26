// src/components/PinPrompt.jsx
import { useEffect, useState } from "react";
import { MAX_PIN_ATTEMPTS, PIN_LOCKOUT_MS, getPinLockedUntil } from "../utils/pinAuth";

export default function PinPrompt({ onUnlock, onCancel }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const remaining = Math.max(0, lockedUntil - now);
  const locked = remaining > 0;

  useEffect(() => {
    getPinLockedUntil().then(setLockedUntil);
  }, []);

  useEffect(() => {
    if (!locked) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [locked]);

  const handleSubmit = (e) => {
    e.preventDefault();
    setError("");

    if (!pin) {
      setError("Please enter your PIN");
      return;
    }

    onUnlock(pin, ({ ok, attempts, lockedUntil: until }) => {
      setPin("");
      if (ok) return;
      setNow(Date.now());
      setLockedUntil(until);
      if (!until) setError(`Incorrect PIN. Attempt ${attempts}/${MAX_PIN_ATTEMPTS}`);
    });
  };

  const countdown = `${Math.floor(remaining / 60000)}:${String(Math.floor(remaining / 1000) % 60).padStart(2, "0")}`;

  return (
    <div className="pin-prompt-overlay">
      <div className="pin-prompt-card">
        <h2 className="pin-prompt-title">🔒 Enter PIN</h2>
        <p className="pin-prompt-subtitle">
          Enter your PIN to turn on the Password Manager
        </p>

        <form onSubmit={handleSubmit}>
          <input
            type="password"
            className="input pin-input"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Enter PIN"
            aria-label="PIN"
            maxLength={6}
            autoFocus
            disabled={locked}
          />

          {locked ? (
            <div className="pin-error" role="alert">
              Too many attempts. Locked for {PIN_LOCKOUT_MS / 60000} minutes ({countdown} left)
            </div>
          ) : (
            error && <div className="pin-error" role="alert">{error}</div>
          )}

          <div className="pin-prompt-actions">
            <button type="button" className="btn-muted small" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn-primary small" disabled={locked}>
              Unlock
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
