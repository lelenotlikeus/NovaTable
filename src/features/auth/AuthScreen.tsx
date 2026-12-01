import { type FormEvent, useState } from "react";
import { ArrowRight, Compass, LockKeyhole, Mail, UserRound } from "lucide-react";
import { loginAccount, registerAccount, TwoFactorRequiredError } from "../../infrastructure/localPlatform";
import { remoteApi, remoteApiEnabled } from "../../infrastructure/remoteApi";
import type { UserProfile } from "../../domain/platform/types";

type AuthMode = "login" | "register" | "recover" | "reset";
const copy = {
  login: ["Welcome back", "Sign in to play", "Your friends and decks are waiting."],
  register: ["Join NovaTable", "Create your account", "One identity for every lobby and game."],
  recover: ["Account recovery", "Forgot your password?", "Enter the email address you use for NovaTable."],
  reset: ["Account recovery", "Set a new password", "Enter the code from your email and choose a new password."]
} as const;

export function AuthScreen({ onAuthenticated, sessionExpired = false }: { onAuthenticated: (user: UserProfile) => void; sessionExpired?: boolean }) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [identity, setIdentity] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [needsTwoFactor, setNeedsTwoFactor] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(sessionExpired ? "Your online session ended. Sign in again to continue." : null);
  const [loading, setLoading] = useState(false);
  const recovering = mode === "recover" || mode === "reset";

  function changeMode(next: AuthMode) {
    setMode(next); setPassword(""); setCode(""); setResetCode("");
    setNeedsTwoFactor(false); setError(null); setNotice(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(null); setNotice(null); setLoading(true);
    try {
      if (mode === "recover") {
        const address = recoveryEmail.trim();
        await remoteApi("/password-reset/request", { method: "POST", body: JSON.stringify({ email: address }) });
        setRecoveryEmail(address);
        changeMode("reset");
        setNotice("If a NovaTable account uses that email, a code will arrive shortly.");
        return;
      }
      if (mode === "reset") {
        await remoteApi("/password-reset/confirm", { method: "POST", body: JSON.stringify({ email: recoveryEmail.trim(), code: resetCode, newPassword: password }) });
        setIdentity(recoveryEmail.trim());
        changeMode("login");
        setNotice("Password updated. Sign in with your new password.");
        return;
      }
      const user = mode === "login"
        ? await loginAccount(identity, password, code)
        : await registerAccount({ email, username, displayName, password });
      onAuthenticated(user);
    } catch (cause) {
      if (cause instanceof TwoFactorRequiredError) { setNeedsTwoFactor(true); setError(cause.message); return; }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setLoading(false); }
  }

  return (
    <main className="auth-screen nova-auth">
      <section className="auth-story">
        <div className="brand-lockup"><img src="/novatable-logo.svg" alt="" /><strong>NovaTable</strong></div>
        <div className="auth-story__copy">
          <span className="kicker">The Astral Table</span>
          <h1>Every game starts with a seat.</h1>
          <p>Bring your deck. Find your pod. Make the table yours.</p>
        </div>
        <div className="auth-editions"><Compass size={16} aria-hidden="true" /><span>Commander</span>{remoteApiEnabled && <><i aria-hidden="true" /><span>Vintage Cube</span></>}</div>
      </section>

      <section className="auth-panel">
        <div className="auth-panel__inner">
          <span className="kicker">{copy[mode][0]}</span>
          <h2>{copy[mode][1]}</h2>
          <p>{copy[mode][2]}</p>
          {!recovering && <div className="auth-tabs">
            <button type="button" aria-pressed={mode === "login"} className={mode === "login" ? "is-active" : ""} disabled={loading} onClick={() => { if (mode !== "login") changeMode("login"); }}>Login</button>
            <button type="button" aria-pressed={mode === "register"} className={mode === "register" ? "is-active" : ""} disabled={loading} onClick={() => { if (mode !== "register") changeMode("register"); }}>Register</button>
          </div>}
          <form key={mode} onSubmit={submit} className="auth-fields">
            {notice && <p className="auth-message" role="status">{notice}</p>}
            {mode === "login" ? (
              <label>Email or username<span><UserRound size={15} /><input value={identity} onChange={(event) => setIdentity(event.target.value)} autoComplete="username" autoFocus={notice !== null} required /></span></label>
            ) : mode === "register" ? (
              <>
                <label>Email<span><Mail size={15} /><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></span></label>
                <label>Username<span><UserRound size={15} /><input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></span></label>
                <label>Display name<span><UserRound size={15} /><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" required /></span></label>
              </>
            ) : mode === "recover" ? (
              <label>Account email<span><Mail size={15} /><input type="email" value={recoveryEmail} onChange={(event) => setRecoveryEmail(event.target.value)} autoComplete="email" maxLength={254} required autoFocus /></span></label>
            ) : (
              <label>Reset code<span><LockKeyhole size={15} /><input value={resetCode} onChange={(event) => setResetCode(event.target.value.toUpperCase())} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} pattern="[0-9A-F]{16}" maxLength={16} title="Enter the 16-character code from the email." required autoFocus /></span></label>
            )}
            {mode !== "recover" && <label>{mode === "reset" ? "New password" : "Password"}<span><LockKeyhole size={15} /><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} maxLength={mode === "reset" ? 256 : undefined} required /></span></label>}
            {mode === "login" && needsTwoFactor && <label>Authenticator code<span><LockKeyhole size={15} /><input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus /></span></label>}
            {mode === "login" && remoteApiEnabled && <button className="auth-link" type="button" disabled={loading} onClick={() => {
              if (identity.includes("@")) setRecoveryEmail(identity);
              changeMode("recover");
            }}>Forgot password?</button>}
            {error && <div className="inline-error" role="alert">{error}</div>}
            <button className="primary-button auth-submit" disabled={loading}>
              {loading ? "Please wait…" : mode === "login" ? needsTwoFactor ? "Verify & login" : "Login" :
                mode === "register" ? "Create account" : mode === "recover" ? "Send reset code" : "Reset password"}<ArrowRight size={16} />
            </button>
            {recovering && <div className="auth-link-row">
              <button className="auth-link" type="button" disabled={loading} onClick={() => changeMode("login")}>Back to login</button>
              {mode === "reset" && <button className="auth-link" type="button" disabled={loading} onClick={() => changeMode("recover")}>Request another code</button>}
            </div>}
          </form>
          {!recovering && <small className="local-note">{remoteApiEnabled ? "Use your NovaTable account to sign in." : "Local mode: this account stays on this device."}</small>}
        </div>
      </section>
    </main>
  );
}
