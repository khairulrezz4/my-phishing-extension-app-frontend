// src/RFPasswordManagerPopup.jsx
import { useState, useEffect, useCallback, useRef } from "react";
import "./index.css";
import { PowerIcon } from "./components/Icons";
import HomePage from "./components/HomePage";
import VaultPage from "./components/VaultPage";
import AddPasswordPage from "./components/AddPasswordPage";
import PinSetup from "./components/PinSetup";
import PinPrompt from "./components/PinPrompt";
import { queryLocalModel, classifyRisk, checkBeforeFill } from "./utils/api";
import { withScheme, originOf, checkUrlMatchesCredentials } from "./utils/url";
import { 
  loadStorageData, 
  saveStorageData, 
  setAutofillEnabled as sendAutofillEnabled,
  fillCredential,
  openAndFill
} from "./utils/chrome";
import {
  isPinSetup,
  savePin,
  verifyPin,
  isSessionUnlocked,
  createSession,
  clearSession,
  extendSession,
  getSessionPin
} from "./utils/pinAuth";
import { logEvent, EventTypes, exportLogsAsTxt } from "./utils/eventLogger";
import { encryptCredential, openVault, mergeUpgrades } from "./utils/encryption";

export default function RFPasswordManagerPopup() {
  const [autofillEnabled, setAutofillEnabled] = useState(null); // null until read from storage
  const [page, setPage] = useState("home");
  const [statusMessage, setStatusMessage] = useState("");
  const [credentials, setCredentials] = useState([]);
  const [currentTabUrl, setCurrentTabUrl] = useState("");
  const [form, setForm] = useState({ site: "", username: "", password: "" });
  const [revealedId, setRevealedId] = useState(null);
  const [siteRisk, setSiteRisk] = useState(null); // { score, features, checkedUrl, message }
  const [siteChecking, setSiteChecking] = useState(false);
  const [homeRisk, setHomeRisk] = useState(null); // { status: 'legit'|'phishing'|'unknown'|'error', score, url, tabId }
  const [homeChecking, setHomeChecking] = useState(false);

  // PIN authentication states
  const [pinSetupRequired, setPinSetupRequired] = useState(false);
  const [pinPromptVisible, setPinPromptVisible] = useState(false);
  const [loadTrigger, setLoadTrigger] = useState(0); // Force reload trigger
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [tamperedCount, setTamperedCount] = useState(0); // Track tampered credentials detected
  const [validationAlert, setValidationAlert] = useState(null); // { message, type }
  const pendingAction = useRef(null); // 'turnOn' | 'saveCredential', run after PIN unlock
  const riskCheckId = useRef(0); // only the newest tab check may publish its verdict

  const vaultLocked = !(autofillEnabled && pinUnlocked);

  // Read settings and PIN state on popup open
  useEffect(() => {
    loadStorageData(["rf_autofill_enabled"], (res) => {
      const enabled = res.rf_autofill_enabled !== false;
      setAutofillEnabled(enabled);
      isPinSetup((hasPin) => {
        if (!hasPin) {
          setPinSetupRequired(true);
          return;
        }
        isSessionUnlocked((unlocked) => {
          setPinUnlocked(unlocked);
          if (!unlocked && enabled) setPinPromptVisible(true);
        });
      });
    });
  }, []);

  // Decrypted credentials exist in memory only while the vault is unlocked
  useEffect(() => {
    if (!pinUnlocked) {
      setCredentials([]);
      setRevealedId(null);
      return;
    }

    let cancelled = false;
    getSessionPin((pin) => {
      if (cancelled) return;
      if (!pin) {
        setPinUnlocked(false);
        setPinPromptVisible(true);
        return;
      }
      loadStorageData(["rf_creds"], async (res) => {
        const list = Array.isArray(res.rf_creds) ? res.rf_creds : [];
        const vault = await openVault(list, pin);

        if (vault.changed) {
          // Re-read so a save or delete made during decryption is not overwritten.
          loadStorageData(["rf_creds"], (latest) => {
            persist(mergeUpgrades(latest.rf_creds || [], list, vault.stored));
          });
        }
        if (cancelled) return;

        setCredentials(vault.credentials);
        setTamperedCount(vault.corrupted.length);
        if (vault.corrupted.length > 0) {
          setStatusMessage(`⚠️ Security Alert: ${vault.corrupted.length} tampered credential(s) detected and rejected!`);
          logEvent(EventTypes.SECURITY_THREAT, {
            message: `Tampered credentials detected: ${vault.corrupted.length}`,
            action: 'rejected'
          });
        }
      });
    });
    return () => { cancelled = true; };
  }, [pinUnlocked, loadTrigger]);

  // Report the verdict to the worker for the tab that was actually checked
  useEffect(() => {
    if (!homeRisk?.tabId) return;
    chrome.runtime.sendMessage({
      type: 'update-phishing-status',
      tabId: homeRisk.tabId,
      status: homeRisk.status,
      score: homeRisk.score,
      threshold: homeRisk.threshold
    });
  }, [homeRisk]);

  useEffect(() => {
    const refresh = () => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        setCurrentTabUrl(tabs?.[0]?.url || "");
      });
      checkActiveTabRisk();
    };
    refresh();

    const onUpdated = (tabId, changeInfo, tab) => {
      if (changeInfo.status === 'complete' && tab?.active) refresh();
    };
    chrome.tabs.onActivated?.addListener(refresh);
    chrome.tabs.onUpdated?.addListener(onUpdated);

    return () => {
      chrome.tabs.onActivated?.removeListener(refresh);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
    };
  }, [autofillEnabled]);

  // Expects ENCRYPTED records. Decrypted data stays in React state only.
  const persist = (encryptedList) => {
    saveStorageData({ rf_creds: encryptedList }, () => {
      if (chrome.runtime.lastError) setStatusMessage("⚠️ Could not write to storage.");
    });
  };

  function toggleAutofill() {
    // Turning OFF needs no PIN, it only locks
    if (autofillEnabled) {
      performToggleOff();
      return;
    }
    isPinSetup((hasPin) => {
      if (hasPin && !pinUnlocked) {
        pendingAction.current = 'turnOn';
        setPinPromptVisible(true);
        return;
      }
      performToggleOn();
    });
  }

  function performToggleOn() {
    setAutofillEnabled(true);
    saveStorageData({ rf_autofill_enabled: true });
    logEvent(EventTypes.MANAGER_ENABLED);
    logEvent(EventTypes.VAULT_UNLOCKED);
    sendAutofillEnabled(true);
    setStatusMessage("Autofill enabled — vault unlocked");
  }

  function performToggleOff() {
    setAutofillEnabled(false);
    saveStorageData({ rf_autofill_enabled: false });
    logEvent(EventTypes.MANAGER_DISABLED);
    logEvent(EventTypes.VAULT_LOCKED);
    sendAutofillEnabled(false);
    // Lock now: a delayed timer would die with the popup and leave the session open.
    clearSession();
    setPinUnlocked(false);
    setHomeRisk(null);
    setStatusMessage("Autofill disabled — vault locked");
  }

  // Prefill the Add form with the current active tab's site/origin
  function startAdd() {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        let siteValue = '';
        if (tab && tab.url) {
          try {
            const u = new URL(tab.url);
            siteValue = `${u.origin}${u.pathname}`;
          } catch {
            siteValue = '';
          }
        }
        setForm((prev) => ({ ...prev, site: siteValue }));
        setSiteRisk(null);
        setPage('add');
      });
    } catch {
      setForm((prev) => ({ ...prev, site: '' }));
      setSiteRisk(null);
      setPage('add');
    }
  }

  // Run phishing check for the Add form. Stable identity so the form's debounce effect does not loop.
  const onCheckSite = useCallback(async (urlRaw) => {
    const s = (urlRaw || "").trim();
    if (!s) { setSiteRisk(null); return; }
    if (!autofillEnabled) { setSiteRisk(null); return; }
    const siteUrl = withScheme(s);
    try {
      setSiteChecking(true);
      const result = await queryLocalModel(siteUrl);
      const { score: riskScore, threshold, status } = classifyRisk(result);
      const percent = (riskScore * 100).toFixed(1);
      const thresholdPercent = (threshold * 100).toFixed(0);
      const isPhishing = status === 'phishing';

      let message = '';
      if (isPhishing) {
        message = `High-risk site detected (${percent}% ≥ ${thresholdPercent}% threshold)`;
      } else if (riskScore >= Math.max(0.3, threshold - 0.15)) {
        message = `Elevated risk (${percent}%); below block threshold (${thresholdPercent}%)`;
      } else if (riskScore > 0.1) {
        message = `Low risk (${percent}%)`;
      } else {
        message = `Very low risk (${percent}%)`;
      }

      setSiteRisk({
        score: riskScore,
        status,
        threshold,
        phishingLabel: result.phishing_label || null,
        features: result.feature_importance || {},
        checkedUrl: siteUrl,
        message
      });
      setStatusMessage("");
    } catch (e) {
      console.error('Model check failed:', e);
      // Check if server is offline
      if (e.message === 'SERVER_OFFLINE') {
        setSiteRisk({ 
          score: null, 
          features: {}, 
          checkedUrl: siteUrl, 
          message: '⚠️ Server unavailable - Phishing detection offline. Cannot save credentials without security check.',
          serverOffline: true
        });
        setStatusMessage('⚠️ ML Server is offline. Phishing detection unavailable.');
      } else if (e.message === 'SERVER_TIMEOUT') {
        setSiteRisk({ 
          score: null, 
          features: {}, 
          checkedUrl: siteUrl, 
          message: '⚠️ Server timeout - Detection took too long. Cannot save without security check.',
          serverOffline: true
        });
        setStatusMessage('⚠️ Server timeout.');
      } else {
        setSiteRisk({ 
          score: null, 
          features: {}, 
          checkedUrl: siteUrl, 
          message: '⚠️ Could not verify site safety - Unknown error',
          serverOffline: false
        });
      }
    } finally {
      setSiteChecking(false);
    }
  }, [autofillEnabled]);

  // Check phishing status of the currently active tab and expose it on Home page
  async function checkActiveTabRisk() {
    try {
      if (!autofillEnabled) { setHomeRisk(null); return; }
      setHomeChecking(true);
      const checkId = ++riskCheckId.current;
      chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
        try {
          const tab = tabs && tabs[0];
          const tabUrl = tab?.url || '';
          if (!tabUrl) { setHomeRisk({ status: 'unknown', score: null, url: null }); setHomeChecking(false); return; }

          // Only check http/https pages
          if (!/^https?:\/\//i.test(tabUrl)) {
            setHomeRisk({ status: 'unknown', score: null, url: tabUrl });
            setHomeChecking(false);
            return;
          }

          // Normalize
          let siteUrl = tabUrl;
          try {
            const u = new URL(tabUrl);
            siteUrl = `${u.origin}${u.pathname}`;
          } catch { /* best effort */ }

          const result = await queryLocalModel(siteUrl);
          const { score: riskScore, threshold, status } = classifyRisk(result);
          if (checkId !== riskCheckId.current) return;

          // Log phishing detection or safe site verification
          if (status === 'phishing') {
            logEvent(EventTypes.PHISHING_DETECTED, {
              url: siteUrl,
              riskScore: riskScore
            });
          } else if (status === 'legit') {
            logEvent(EventTypes.SITE_VERIFIED_SAFE, {
              url: siteUrl,
              riskScore: riskScore
            });
          }
          
          setHomeRisk({ status, score: riskScore, url: siteUrl, threshold, tabId: tab.id });
        } catch (err) {
          console.error('Home risk check failed:', err);
          if (checkId !== riskCheckId.current) return;
          setHomeRisk({ status: 'error', score: null, url: null });
        } finally {
          if (checkId === riskCheckId.current) setHomeChecking(false);
        }
      });
    } catch (e) {
      console.error('checkActiveTabRisk outer error:', e);
      setHomeRisk({ status: 'error', score: null, url: null });
      setHomeChecking(false);
    }
  }

  async function onSaveCredential(e) {
    e.preventDefault();
    const s = (form.site || "").trim();
    if (!autofillEnabled) { setStatusMessage("Autofill is disabled — cannot save."); return; }
    if (!s) { setStatusMessage("Please enter the Site URL."); return; }
    // Ensure a password value is provided before saving
    const p = (form.password || "").trim();
    if (!p) { setValidationAlert({ message: "Please enter the password to save.", type: 'error' }); return; }
    // Ensure username is provided too
    const u = (form.username || "").trim();
    if (!u) { setValidationAlert({ message: "Please enter the username/email to save.", type: 'error' }); return; }

    // Enforce complexity: min length, number, special char
    const minLen = 6;
    const hasNumber = /\d/.test(p);
    const hasSpecial = /[^A-Za-z0-9]/.test(p);
    if (p.length < minLen) { setValidationAlert({ message: `Password must be at least ${minLen} characters.`, type: 'error' }); return; }
    if (!hasNumber) { setValidationAlert({ message: 'Password must include at least one number.', type: 'error' }); return; }
    if (!hasSpecial) { setValidationAlert({ message: 'Password must include at least one special character (e.g. !@#$%).', type: 'error' }); return; }
    
    if (siteChecking) {
      setStatusMessage("⚠️ Please wait for phishing check to complete...");
      return;
    }
    if (siteRisk?.serverOffline) {
      setStatusMessage("⚠️ Cannot save: ML Server is offline. Phishing detection required.");
      return;
    }
    // No verdict yet, or the last check failed: run it and let the user press Save again.
    if (typeof siteRisk?.score !== 'number') {
      setStatusMessage("⚠️ Phishing check required before saving.");
      await onCheckSite(s);
      return;
    }

    getSessionPin(async (pin) => {
      if (pin) {
        await performSave(s, pin);
        return;
      }
      pendingAction.current = 'saveCredential';
      setPinPromptVisible(true);
      setStatusMessage("Session expired. Please enter your PIN.");
    });
  }

  async function performSave(s, pin) {
    try {
      // Defensive password complexity check in performSave as an extra
      // safeguard for any code path that might call this directly.
      const pwd = (form.password || "").trim();
      const minLen = 6;
      const hasNumber = /\d/.test(pwd);
      const hasSpecial = /[^A-Za-z0-9]/.test(pwd);
      if (!pwd) {
        setStatusMessage("Please enter the password to save.");
        return;
      }
      if (pwd.length < minLen || !hasNumber || !hasSpecial) {
        setStatusMessage("Password must be at least 6 characters and include a number and a special character.");
        return;
      }

      // Do NOT trigger model detection here anymore.
      // We rely on the earlier on-blur check and simply save the credential.
      const siteUrl = withScheme(s);

      let normalizedSite = form.site;
      try {
        const u2 = new URL(siteUrl);
        // Remove query parameters and hash - store only origin + pathname
        // This prevents issues with dynamic query params (e.g., Google sign-in URLs)
        let pathname = u2.pathname;
        // Optionally clean up common auth paths to just base path
        // e.g., /v3/signin/identifier -> /v3/signin
        if (pathname.includes('/signin/') || pathname.includes('/login/')) {
          const parts = pathname.split('/');
          const signinIndex = parts.findIndex(p => p === 'signin' || p === 'login');
          if (signinIndex > -1) {
            pathname = parts.slice(0, signinIndex + 1).join('/');
          }
        }
        normalizedSite = `${u2.origin}${pathname}`;
      } catch { /* keep the typed value */ }

      const newCred = {
        id: Date.now(),
        site: normalizedSite,
        username: form.username,
        password: form.password,
        riskScore: siteRisk && typeof siteRisk.score === 'number' ? siteRisk.score : null,
        riskFactors: (siteRisk && siteRisk.features) || {}
      };

      const encryptedCred = await encryptCredential(newCred, pin);

      // Prepend to the ENCRYPTED list in storage, never to the decrypted state
      loadStorageData(['rf_creds'], (res) => {
        persist([encryptedCred, ...(Array.isArray(res.rf_creds) ? res.rf_creds : [])]);
        setCredentials((prev) => [newCred, ...prev]);
        setLoadTrigger((prev) => prev + 1);
      });

      // Log password saved event
      logEvent(EventTypes.PASSWORD_SAVED, {
        domain: normalizedSite,
        riskScore: newCred.riskScore
      });
      
      setForm({ site: "", username: "", password: "" });
      setSiteRisk(null);
      setPage("home");
      setStatusMessage("Saved ✓ (Encrypted)");
    } catch (error) {
      console.error('[Encryption Error]', error);
      setStatusMessage("Encryption failed. Please try again.");
    }
  }

  function onDelete(id) {
    const deletedCred = credentials.find((c) => c.id === id);
    
    // Load encrypted credentials from storage, filter out the deleted one, save back
    loadStorageData(['rf_creds'], (res) => {
      const encryptedList = Array.isArray(res.rf_creds) ? res.rf_creds : [];
      const filteredEncrypted = encryptedList.filter((c) => c.id !== id);
      
      // Save filtered encrypted list back to storage
      persist(filteredEncrypted);
      
      // Update UI state (decrypted list)
      const filteredDecrypted = credentials.filter((c) => c.id !== id);
      setCredentials(filteredDecrypted);
      setLoadTrigger((prev) => prev + 1);
      
      // Log password deleted event
      if (deletedCred) {
        logEvent(EventTypes.PASSWORD_DELETED, {
          domain: deletedCred.site
        });
      }
      
      setStatusMessage("Deleted");
    });
  }

  function onClearCorrupted() {
    getSessionPin((pin) => {
      if (!pin) {
        setStatusMessage("PIN required to clean up data");
        return;
      }
      loadStorageData(['rf_creds'], async (res) => {
        const list = Array.isArray(res.rf_creds) ? res.rf_creds : [];
        const bad = new Set((await openVault(list, pin)).corrupted);
        persist(list.filter((record) => !bad.has(record)));

        setTamperedCount(0);
        setStatusMessage(`Cleaned ${bad.size} corrupted credential(s)`);
        logEvent(EventTypes.SECURITY_THREAT, {
          message: `Cleaned ${bad.size} corrupted credentials`,
          action: 'removed'
        });
        setLoadTrigger(prev => prev + 1);
      });
    });
  }

  function onReveal(id) {
    // No PIN check here anymore - just toggle reveal
    const isRevealing = revealedId !== id;
    setRevealedId(revealedId === id ? null : id);
    
    // Log password revealed event (only when revealing, not hiding)
    if (isRevealing) {
      const cred = credentials.find((c) => c.id === id);
      if (cred) {
        logEvent(EventTypes.PASSWORD_REVEALED, {
          domain: cred.site
        });
      }
    }
  }

  function onCopy(text, domain = 'unknown') {
    navigator.clipboard.writeText(text).then(() => {
      setStatusMessage("Copied to clipboard");
      setTimeout(() => setStatusMessage(""), 1200);
      
      // Log password copied event
      logEvent(EventTypes.PASSWORD_COPIED, { domain });
    });
  }

  async function onOpenSite(savedSite) {
    let finalUrl = savedSite || '';
    if (!/^\s*https?:\/\//i.test(finalUrl)) finalUrl = 'https://' + finalUrl.trim();

    try {
      const u = new URL(finalUrl);

      // Known auth hosts: open origin only
      const authHosts = ['accounts.google.com', 'login.microsoftonline.com', 'login.live.com'];
      if (authHosts.some(h => u.hostname.includes(h))) {
        finalUrl = u.origin;
      } else {
        // Keep pathname, drop query string
        finalUrl = `${u.origin}${u.pathname}`;
      }

      // Availability check: try HEAD on the chosen URL and fall back to origin on failure
      try {
        const resp = await fetch(finalUrl, { method: 'HEAD', mode: 'cors' });
        if (!resp.ok) {
          finalUrl = u.origin;
        }
      } catch {
        // network or CORS error — fallback to origin
        finalUrl = u.origin;
      }
    } catch {
      // Invalid URL — open a blank page instead of causing errors
      finalUrl = 'about:blank';
    }

    chrome.tabs.create({ url: finalUrl });
  }

  function onFillCredential(cred) {
    const site = withScheme(cred.site);
    const logFill = () => logEvent(EventTypes.PASSWORD_AUTOFILLED, { domain: cred.site });
    const block = (verdict) => {
      logEvent(EventTypes.AUTOFILL_BLOCKED, { domain: cred.site, reason: verdict });
      setStatusMessage(verdict === 'phishing'
        ? '🚫 Autofill blocked on a suspected phishing site.'
        : '🚫 Autofill blocked: phishing check unavailable.');
    };

    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tab = tabs?.[0];
      if (!originOf(site)) {
        setStatusMessage('Could not fill this page');
        return;
      }

      // Fill the current tab only on the exact origin of the saved site; otherwise open that site.
      const sameTab = !!tab?.id && originOf(tab.url) === originOf(site);
      const target = new URL(sameTab ? tab.url : site);
      setStatusMessage('Checking site before filling...');
      const verdict = await checkBeforeFill(`${target.origin}${target.pathname}`);
      if (verdict !== 'legit') {
        block(verdict);
        return;
      }

      if (!sameTab) {
        openAndFill(site, cred);
        logFill();
        setStatusMessage('Opening site and filling...');
        return;
      }
      fillCredential(tab.id, cred, (resp) => {
        if (resp?.blocked) {
          block('phishing');
        } else if (resp?.ok) {
          logFill();
          setStatusMessage('Filled current tab');
        } else {
          setStatusMessage('Could not fill this page');
        }
      });
    });
  }

  // PIN Setup handler
  const handlePinSetup = (pin) => {
    savePin(pin, () => {
      setPinSetupRequired(false);
      createSession(pin, () => {
        setPinUnlocked(true);
        setStatusMessage("PIN set successfully");
        logEvent(EventTypes.PIN_CREATED);
      });
    });
  };

  // PIN Unlock handler
  const handlePinUnlock = async (pin, callback) => {
    const result = await verifyPin(pin);
    if (!result.ok) {
      logEvent(EventTypes.PIN_FAILED);
      callback(result);
      return;
    }
    logEvent(EventTypes.PIN_VERIFIED);
    createSession(pin, () => {
      callback(result);
      setPinUnlocked(true);
      setPinPromptVisible(false);
      setLoadTrigger(prev => prev + 1);

      const pending = pendingAction.current;
      pendingAction.current = null;
      if (pending === 'turnOn') performToggleOn();
      else setStatusMessage("Unlocked");
      if (pending === 'saveCredential') {
        setTimeout(() => document.querySelector('.add-form form')?.requestSubmit(), 50);
      }
    });
  };

  // Keep the session alive while the popup is open and unlocked
  useEffect(() => {
    if (!pinUnlocked) return undefined;
    const keepAlive = () => extendSession((alive) => { if (!alive) setPinUnlocked(false); });
    keepAlive();
    const id = setInterval(keepAlive, 60 * 1000);
    return () => clearInterval(id);
  }, [pinUnlocked]);

  return (
    <div className="popup">
      {validationAlert && (
        <div aria-modal="true" role="alertdialog" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div style={{ width: 420, maxWidth: '94%', background: '#0f1724', borderRadius: 10, padding: 18, boxShadow: '0 8px 30px rgba(0,0,0,0.6)', color: '#fff' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 38, height: 38, borderRadius: 8, background: '#b71c1c', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>
                !
              </div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>Missing information</div>
            </div>
            <div style={{ marginTop: 10, color: '#e6e6e6', fontSize: 14 }}>{validationAlert.message}</div>
            <div style={{ marginTop: 16, textAlign: 'right' }}>
              <button className="btn-primary small" onClick={() => setValidationAlert(null)}>OK</button>
            </div>
          </div>
        </div>
      )}
      {/* PIN Setup Modal */}
      {pinSetupRequired && (
        <PinSetup onPinSet={handlePinSetup} />
      )}

      {/* PIN Prompt Modal */}
      {pinPromptVisible && !pinSetupRequired && (
        <PinPrompt 
          onUnlock={handlePinUnlock} 
          onCancel={() => {
            pendingAction.current = null;
            setPinPromptVisible(false);
          }}
        />
      )}

      <header className="popup-header">
        <div className="left">
          <button
            className={`btn-circle ${autofillEnabled ? "on" : "off"}`}
            onClick={toggleAutofill}
            aria-pressed={!!autofillEnabled}
            title={autofillEnabled ? "Disable detection & autofill" : "Enable detection & autofill"}
          >
            <PowerIcon />
          </button>
          <h1 className="title">Password Manager</h1>
        </div>
      </header>

      <div className="status-row">
        <div className="status-label">Autofill Detection</div>
        <div className="status-value">{autofillEnabled ? "ON" : "OFF"}</div>
      </div>

      {page === "home" && (
        <HomePage
          credentials={credentials}
          autofillEnabled={autofillEnabled}
          riskStatus={homeRisk?.status || 'unknown'}
          riskScore={homeRisk?.score ?? null}
          riskThreshold={homeRisk?.threshold ?? 0.5}
          riskChecking={homeChecking}
          onNavigateToVault={() => setPage("vault")}
          onNavigateToAdd={startAdd}
          tamperedCount={tamperedCount}
          onClearCorrupted={onClearCorrupted}
        />
      )}

      {page === "vault" && (
        <VaultPage
          vaultLocked={vaultLocked}
          onUnlock={autofillEnabled ? () => setPinPromptVisible(true) : null}
          credentials={credentials}
          currentTabUrl={currentTabUrl}
          checkUrlMatch={checkUrlMatchesCredentials}
          revealedId={revealedId}
          onBack={() => setPage("home")}
          onFillCredential={onFillCredential}
          onOpenSite={onOpenSite}
          onReveal={onReveal}
          onCopy={onCopy}
          onDelete={onDelete}
          tamperedCount={tamperedCount}
          onClearCorrupted={onClearCorrupted}
        />
      )}

      {page === "add" && (
        <AddPasswordPage
          form={form}
          onFormChange={setForm}
          onSave={onSaveCredential}
          onCheckSite={onCheckSite}
          siteRisk={siteRisk}
          siteChecking={siteChecking}
          onCancel={() => setPage("home")}
        />
      )}

      <div className="footer">
        {statusMessage && <div className="toast">{statusMessage}</div>}
        <div className="footer-row">
          <div className="version">v0.3</div>
          <button className="link-btn" onClick={() => exportLogsAsTxt(() => setStatusMessage("Logs exported"))}>
            Export Logs
          </button>
        </div>
      </div>
    </div>
  );
}
