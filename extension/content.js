// ─────────────────────────────────────────────────────────────────────────────
// ShhhGift — Content Script  (injected into web.whatsapp.com)
// ─────────────────────────────────────────────────────────────────────────────
//
// This is the main engine of the extension. It runs inside the WhatsApp Web
// page and does three big things:
//   1. Scrolls the chat upward to load as many messages as possible
//   2. Scrapes and groups those messages by sender
//   3. Sends them to an AI provider, then renders the gift ideas in a sidebar
//
// Everything lives inside an IIFE to avoid polluting the page's global scope.
// ─────────────────────────────────────────────────────────────────────────────

(function () {

  // ── Singleton guard ──────────────────────────────────────────────────────────
  // Chrome re-injects this file on every icon click. The guard makes sure we
  // only attach one message listener and keep one shared state object.
  if (window.__shhhGiftLoaded) return;
  window.__shhhGiftLoaded = true;

  // The DOM id of our sliding sidebar — used everywhere to find or create it.
  const SIDEBAR_ID = "shhh-gift-sidebar";

  // Shared state: the last scraped result + how many days we managed to scroll.
  // Stored here so the "back" button in results can repopulate the people-picker
  // without re-scraping the whole chat.
  let globalPeople     = null;
  let globalScrollDays = 30;

  // ── Message listener (from background.js) ───────────────────────────────────
  // background.js sends { action: "extract" } when the icon is clicked.
  // We also support { action: "open_settings" } so future features can deeplink
  // directly to the settings screen.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === "extract")       startExtraction();
    if (msg.action === "open_settings") showSettingsPanel();
  });

  // ── Provider definitions ─────────────────────────────────────────────────────
  // Each entry describes one AI backend we support. The UI reads from this
  // object to render tabs, labels, hints, and placeholders — so adding a new
  // provider only requires one entry here (plus a fetch function below).
  const PROVIDERS = {
    claude: {
      id:         "claude",
      label:      "Claude (Anthropic)",
      emoji:      "🟣",
      placeholder:"sk-ant-api03-...",
      keyHint:    `Get your key at <a href="https://console.anthropic.com/account/keys" target="_blank" class="gx-a">console.anthropic.com</a>`,
      storageKey: "anthropicKey",
      // Best Darija / mixed-language understanding of the three options
      badge:      "Best Darija quality",
    },
    openai: {
      id:         "openai",
      label:      "OpenAI / GitHub Models",
      emoji:      "⚫",
      placeholder:"sk-... or github_pat_...",
      keyHint:    `OpenAI key: <a href="https://platform.openai.com/api-keys" target="_blank" class="gx-a">platform.openai.com</a><br>GitHub (free!): Settings → Developer settings → Tokens (classic). No scopes needed.`,
      storageKey: "openaiKey",
      // GitHub Models endpoint is genuinely free — confirmed and tested
      badge:      "GitHub = Free ✓",
    },
    gemini: {
      id:         "gemini",
      label:      "Google Gemini Flash",
      emoji:      "🔵",
      placeholder:"AIza...",
      // Note: Gemini API is NOT free — users need a paid Google AI Studio account
      keyHint:    `Get your key at <a href="https://aistudio.google.com/app/apikey" target="_blank" class="gx-a">aistudio.google.com</a> — requires a Google AI Studio account (paid)`,
      storageKey: "geminiKey",
      badge:      "Multilingual",
    },
  };

  // ── Entry point ──────────────────────────────────────────────────────────────
  // Called every time the user clicks the extension icon (via the message above).
  // If the sidebar is already open, clicking again closes it — toggle behaviour.
  async function startExtraction() {
    const existing = document.getElementById(SIDEBAR_ID);
    if (existing) { existing.remove(); return; }

    // Load the saved provider + key from Chrome's synced storage
    const stored   = await chrome.storage.sync.get(["selectedProvider", "anthropicKey", "openaiKey", "geminiKey"]);
    const provider = stored.selectedProvider || "claude";
    const apiKey   = stored[PROVIDERS[provider].storageKey];

    // No key saved yet → show settings so the user can add one
    if (!apiKey) {
      showSettingsPanel(true);
      return;
    }

    showLoading("Starting…");

    try {
      // Step 1: scroll the chat upward to surface historical messages
      const daysScrolled = await scrollToLoadMessages();
      globalScrollDays   = daysScrolled;

      // Step 2: scrape all visible messages and group them by sender name
      const result = scrapeMessages();
      globalPeople = result;

      const { myName, messagesBySender } = result;

      // Only show "other" people (not the user themselves)
      const others = Object.keys(messagesBySender).filter(
        s => s !== myName && s !== "Me"
      );

      if (others.length === 0) {
        showError("Only your own messages were found. Open the other person's chat and try again.");
        return;
      }

      // One person → analyse directly. Multiple → let the user pick.
      if (others.length === 1) {
        await analyse(others[0], messagesBySender[others[0]], daysScrolled, provider, apiKey);
      } else {
        showPeoplePicker(others, messagesBySender, daysScrolled, provider, apiKey);
      }

    } catch (err) {
      showError(err.message);
    }
  }

  // ── Analyse one person ───────────────────────────────────────────────────────
  // Takes all messages from a single sender, ships them to the AI, then shows
  // the gift cards (or the "nothing found" empty state).
  async function analyse(person, messages, daysScrolled, provider, apiKey) {
    showLoading(`Reading ${messages.length} messages from ${person}…`);
    try {
      const gifts = await fetchGiftIdeas(person, messages, provider, apiKey);
      showResults(person, gifts, messages.length, daysScrolled, provider, apiKey);
    } catch (err) {
      showError(err.message);
    }
  }

  // ── Detect my own name ───────────────────────────────────────────────────────
  // WhatsApp Web stamps every outgoing message with a metadata attribute like
  // "[HH:MM, DD/MM/YYYY] YourName: " — we parse that to know which sender is "me"
  // so we can exclude our own messages from the gift analysis.
  function detectMyName() {
    const outgoing = document.querySelectorAll("[data-pre-plain-text]");
    for (const el of outgoing) {
      const parent = el.closest(".message-out, [class*='message-out']");
      if (parent) {
        const meta = el.getAttribute("data-pre-plain-text") || "";
        const m    = meta.match(/\]\s*(.+?):\s*$/);
        if (m) return m[1].trim();
      }
    }
    return "Me"; // fallback if detection fails
  }

  // ── Scroll to load messages ──────────────────────────────────────────────────
  // WhatsApp Web uses virtual scrolling — only messages near the viewport are in
  // the DOM. We have to physically scroll up (simulating wheel events) to force
  // older messages to load. We keep going until either:
  //   • The scroll height stops changing for 8 consecutive checks (= top reached)
  //   • We've done 200 iterations (safety cap — ~26 seconds at 130ms/step)
  //
  // After scrolling we jump back to the bottom so the user's chat isn't displaced.
  async function scrollToLoadMessages() {
    updateStatus("Loading your old messages… 📜");

    const panel = findChatPanel();
    if (!panel) {
      updateStatus("Reading visible messages…");
      return 1;
    }

    // Pin "now" so relative date comparisons are stable throughout the loop
    const startDate = new Date();
    startDate.setHours(23, 59, 59, 999);

    let oldestDateSeen = new Date(); // will only move backwards
    let lastHeight     = -1;
    let stableCount    = 0;

    // Funny loading quips — one shown every 15 scroll steps
    const loadingQuips = [
      "Loading your old messages… 📜",
      "Digging through chat history… 🕵️",
      "Scrolling back in time… ⏳",
      "Finding gift clues like a detective… 🔍",
      "This friendship runs deep 💚",
      "Your friend better appreciate this 😄",
      "Loading... and judging your 3 AM life choices. 🌙",
      "Almost there, I think?",
      "So. Many. Typos. ⌨️",
      "Shhh… gift intel loading 🎁",
      "The past holds secrets… 🔮",
      "Going deeper into the archives…",
      "Almost got it! Hang tight ✨",
    ];

    // 200 iterations × 130ms ≈ 26 seconds max scroll time
    for (let i = 0; i < 200; i++) {
      // WhatsApp needs both a WheelEvent and a direct scrollTop mutation to
      // reliably load older messages on all browser versions
      panel.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true, cancelable: true, deltaY: -1000, deltaMode: 0
      }));
      panel.scrollTop = Math.max(0, panel.scrollTop - 1200);
      panel.dispatchEvent(new Event("scroll", { bubbles: true }));

      await sleep(130);

      // Keep track of the oldest date-divider we've ever seen — gives us the
      // span of history loaded (used in the "X days of history" meta line)
      const oldest = getOldestVisibleDate();
      if (oldest && oldest < oldestDateSeen) {
        oldestDateSeen = oldest;
      }

      // Rotate the fun status message every 15 steps
      if (i % 15 === 0) {
        updateStatus(loadingQuips[Math.floor(i / 15) % loadingQuips.length]);
      }

      // Stable-height counter: if the DOM height hasn't changed for 8 checks
      // in a row we've almost certainly hit the very top of the chat.
      const currentHeight = panel.scrollHeight;
      if (currentHeight === lastHeight) {
        stableCount++;
        if (stableCount >= 8) {
          updateStatus("All messages loaded! Analysing… 🎀");
          break;
        }
      } else {
        stableCount = 0;
      }
      lastHeight = currentHeight;

      // Belt-and-suspenders: if we're at scrollTop ≤ 2 AND stable, we're done
      if (panel.scrollTop <= 2 && stableCount >= 5) break;
    }

    // Calculate how many calendar days we managed to load
    const msFinal    = startDate - oldestDateSeen;
    const daysLoaded = Math.max(1, Math.floor(msFinal / (1000 * 60 * 60 * 24)));

    // Jump back to the bottom so the user's chat view is restored
    panel.scrollTop = panel.scrollHeight;
    panel.dispatchEvent(new Event("scroll", { bubbles: true }));
    await sleep(400);

    return daysLoaded;
  }

  // Find the scrollable message container inside WhatsApp's DOM.
  // WhatsApp changes its class names frequently, so we try several selectors
  // and fall back to "tallest scrollable div in #main".
  function findChatPanel() {
    const selectors = [
      '[data-testid="conversation-panel-messages"]',
      '#main .copyable-area [role="application"]',
      '#main [data-tab="8"]',
      '#main div[tabindex="-1"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 100) return el;
    }
    // Fallback: find the tallest overflowing div inside #main
    const main = document.querySelector("#main");
    if (!main) return null;
    let best = null, bestH = 0;
    for (const div of main.querySelectorAll("div")) {
      if (div.scrollHeight > div.clientHeight + 100 && div.scrollHeight > bestH) {
        best = div; bestH = div.scrollHeight;
      }
    }
    return best;
  }

  // Scan every visible date-divider label and return the earliest (oldest) date.
  // WhatsApp shows dividers like "Today", "Yesterday", "Monday", "14/01/2024" etc.
  function getOldestVisibleDate() {
    const selectors = [
      '[data-testid="msg-date-divider"] span',
      '[data-testid="cell-frame-title"] span',
      'div[class*="date-divider"] span',
      'div[class*="date"] span',
    ];
    let oldest = null;
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const d = parseDateLabel(el.innerText.trim());
        if (d && (!oldest || d < oldest)) oldest = d;
      }
    }
    return oldest;
  }

  // Parse WhatsApp's localised date labels into real Date objects.
  // Handles English, French, and Arabic relative labels plus numeric formats.
  function parseDateLabel(label) {
    if (!label) return null;
    const l = label.toLowerCase().trim();

    // Relative words → today / yesterday
    if (["today", "aujourd'hui", "اليوم", "hoje"].includes(l)) {
      const d = new Date(); d.setHours(0, 0, 0, 0); return d;
    }
    if (["yesterday", "hier", "أمس", "البارحة", "ontem"].includes(l)) {
      const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(0, 0, 0, 0); return d;
    }

    // Day-of-week names → within the last 7 days
    const weekdays = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
    const wIdx = weekdays.indexOf(l);
    if (wIdx !== -1) {
      const today  = new Date();
      let diff     = today.getDay() - wIdx;
      if (diff <= 0) diff += 7;
      const d = new Date();
      d.setDate(today.getDate() - diff);
      d.setHours(0, 0, 0, 0);
      return d;
    }

    // Numeric formats: DD/MM/YYYY  DD-MM-YYYY  DD.MM.YYYY
    const dmyMatch = label.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
    if (dmyMatch) {
      const day   = dmyMatch[1].padStart(2, "0");
      const month = dmyMatch[2].padStart(2, "0");
      const year  = dmyMatch[3].length === 2 ? "20" + dmyMatch[3] : dmyMatch[3];
      const d     = new Date(`${year}-${month}-${day}T00:00:00`);
      if (!isNaN(d) && d.getFullYear() > 2000) return d;
    }

    // Let the browser's native parser try its luck ("14 April 2024" etc.)
    const direct = new Date(label);
    if (!isNaN(direct) && direct.getFullYear() > 2000) {
      direct.setHours(0, 0, 0, 0);
      return direct;
    }

    return null;
  }

  // ── Scrape messages ──────────────────────────────────────────────────────────
  // Reads the current DOM and extracts all text messages, grouped by sender.
  // We try three progressively-broader strategies to handle WhatsApp DOM changes:
  //   Strategy A: data-pre-plain-text attribute (most reliable, includes sender name)
  //   Strategy B: data-testid="msg-container" with direction class
  //   Strategy C: .message-in / .message-out class-based fallback
  function scrapeMessages() {
    updateStatus("Reading the conversation…");

    const myName           = detectMyName();
    const messagesBySender = {};
    let   totalFound       = 0;

    // Helper: add one message to the right sender bucket, with basic validation
    function add(sender, text) {
      if (!text || text.trim().length < 2) return;
      const clean = text.trim();
      // Skip pure timestamps that somehow end up as message text
      if (clean.match(/^\d{1,2}:\d{2}(\s?(AM|PM))?$/i)) return;
      if (!messagesBySender[sender]) messagesBySender[sender] = [];
      messagesBySender[sender].push(clean);
      totalFound++;
    }

    // ── Strategy A: data-pre-plain-text (most accurate) ────────────────────────
    const copyables = document.querySelectorAll("[data-pre-plain-text]");
    if (copyables.length > 0) {
      for (const el of copyables) {
        const meta        = el.getAttribute("data-pre-plain-text") || "";
        const senderMatch = meta.match(/\]\s*(.+?):\s*$/);
        const sender      = senderMatch ? senderMatch[1].trim() : myName;

        // Clone the element and strip quoted-reply blocks so text from replied-to
        // messages doesn't get credited to the person who quoted them
        const clone = el.cloneNode(true);
        clone.querySelectorAll(
          '[data-testid="quoted-message"], [class*="quoted-message"], [class*="reply-preview"], [class*="ReplyQuote"]'
        ).forEach(q => q.remove());

        const spans = clone.querySelectorAll(
          "span.selectable-text, span[dir='ltr'], span[dir='rtl'], span[dir='auto']"
        );
        const text = spans.length > 0
          ? [...spans].map(sp => sp.innerText).join(" ").trim()
          : clone.innerText.trim();

        if (text) add(sender, text);
      }
    }

    // ── Strategy B: msg-container with direction class ──────────────────────────
    if (totalFound === 0) {
      for (const row of document.querySelectorAll('[data-testid="msg-container"]')) {
        const isOut = row.classList.contains("message-out") ||
                      !!row.querySelector('[data-testid="msg-container"].message-out') ||
                      row.getAttribute("data-id")?.includes('"fromMe":true');
        const sender  = isOut ? myName : "Them";
        const textEl  = row.querySelector(
          '[data-testid="msg-text"] span, .selectable-text span[dir], span[dir="ltr"], span[dir="rtl"], span[dir="auto"]'
        );
        if (textEl) add(sender, textEl.innerText);
      }
    }

    // ── Strategy C: direction-class fallback ────────────────────────────────────
    if (totalFound === 0) {
      document.querySelectorAll('.message-in .selectable-text, [class*="message-in"] span[dir]')
        .forEach(b => { const t = b.innerText.trim(); if (t.length > 2) add("Them", t); });
      document.querySelectorAll('.message-out .selectable-text, [class*="message-out"] span[dir]')
        .forEach(b => { const t = b.innerText.trim(); if (t.length > 2) add(myName, t); });
    }

    return { myName, messagesBySender, total: totalFound };
  }

  // ── System prompt ────────────────────────────────────────────────────────────
  // This is the instruction set we give to the AI. It's deliberately detailed
  // because Algerian conversations mix 4 languages and use number-substitution
  // codes (Arabizi) that a generic LLM would otherwise miss.
  //
  // Key design decisions:
  //   • We teach the AI Arabizi decoding so it can spot "bghit" (I want) etc.
  //   • We list filler phrases that look like gift signals but aren't
  //   • We require exact quotes from the chat so results are verifiable
  //   • We cap at 5 ideas to keep quality high
  const SYSTEM_PROMPT = `You are a thoughtful gift advisor who reads WhatsApp conversations written by Algerians to find genuine gift ideas.

Algerians write in Arabic (Darija), French, Arabizi (Latin+numbers), or a mix.

ARABIZI NUMBERS: , 7=ح, 9=ق, 2=ء,3=ع, 5=خ

KEY VOCABULARY:
- Wanting: bghit/nheb/3jebni/fi bali/kayen fi bali
- Needing: khassni/lazem/ma3ndish/na9es/n7awes/n9elleb
- Physical: t3ban/mrid/dahri yoj3ni/rasi yoj3 fiya/ma n9derch nor9od
- Doing: bdit/rani ndir/rani nt3alm
- Admiring: mliha/3jbnti/lahi barek/thabel

IGNORE: greetings (saha/sbah lkhir), fillers (inchallah/hamdoullah/wallah), laughter (hhhh/lol/mdr/re3t), reactions (wah/hih/labas).

GIFT SIGNALS:
- Strong: direct want/lack, repeated complaint (2+x), specific admiration, new hobby
- Medium: single complaint with context, missing something they had
- Never: locations, vague emotional needs, filler phrases, ambiguous statements

Return ONLY valid JSON, nothing else:
{"gifts":[{"idea":"specific buyable item","category":"experience|object|subscription|food|other","reason":"one sentence why","quote":"exact words from chat"}]}

2-5 ideas max. Quality over quantity. Empty array if no real signals.`;

  // ── AI provider routing ──────────────────────────────────────────────────────
  // Decides which fetch function to call based on the provider the user chose
  // in Settings. We pass the raw message array; the function handles formatting.
  async function fetchGiftIdeas(person, messages, provider, apiKey) {

    // Deduplicate identical messages (copy-pastes, repeated "ok ok ok" etc.)
    // and cap at 600 messages to stay within token limits
    const unique = [...new Set(messages)].slice(-600);

    const conversationText = unique.join("\n");
    const userMsg = `Finding gift ideas for: ${person}\n\nHere are ALL messages written by ${person} — read them carefully for any hint of wants, needs, or interests:\n\n${conversationText}`;

    if (provider === "claude")  return fetchClaude(apiKey, userMsg);
    if (provider === "openai")  return fetchOpenAICompat(apiKey, userMsg, {
      baseUrl: "https://models.inference.ai.azure.com",
      model:   "gpt-4o-mini",
    });
    if (provider === "gemini")  return fetchGemini(apiKey, userMsg);

    throw new Error("Unknown provider. Please reconfigure in Settings.");
  }

  // ── Claude (Anthropic) ───────────────────────────────────────────────────────
  async function fetchClaude(apiKey, userMsg) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type":    "application/json",
        "x-api-key":       apiKey,
        "anthropic-version": "2023-06-01",
        // Required header for direct browser-to-API calls (no proxy)
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model:      "claude-haiku-4-5-20251001",
        max_tokens: 1500,
        system:     SYSTEM_PROMPT,
        messages:   [{ role: "user", content: userMsg }],
      }),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      if (response.status === 401) throw new Error("Invalid Claude API key. Please check Settings.");
      if (response.status === 429) throw new Error("Claude rate limit reached. Please wait a moment.");
      throw new Error(err.error?.message || `Claude API error ${response.status}`);
    }

    const data = await response.json();
    const raw  = data.content?.[0]?.text?.trim() || "{}";
    return parseGiftsJSON(raw);
  }

  // ── Google Gemini ─────────────────────────────────────────────────────────────
  async function fetchGemini(apiKey, userMsg) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: userMsg }] }],
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        }),
      }
    );

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 403) {
        throw new Error("Invalid Gemini API key or billing not enabled. Please check Settings.");
      }
      throw new Error(err.error?.message || `Gemini API error ${response.status}`);
    }

    const data = await response.json();
    const raw  = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "{}";
    return parseGiftsJSON(raw);
  }

  // ── OpenAI / GitHub Models ───────────────────────────────────────────────────
  // GitHub Models exposes an OpenAI-compatible endpoint, so both providers use
  // the same function with different base URLs and models.
  async function fetchOpenAICompat(apiKey, userMsg, { baseUrl, model }) {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens:  1500,
        temperature: 0.3, // slight creativity boost for more varied ideas
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user",   content: userMsg },
        ],
      }),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      if (response.status === 401) throw new Error("Invalid API key. Please check Settings.");
      if (response.status === 429) throw new Error("Rate limit reached. Please wait a moment.");
      const msg = err.error?.message || "";
      if (msg.includes("content management policy") || msg.includes("content_filter")) {
        throw new Error("Request blocked by content filtering. Try switching provider in Settings.");
      }
      throw new Error(msg || `API error ${response.status}`);
    }

    const data = await response.json();

    // The API can signal filtering via finish_reason even on a 200 response
    if (data.choices?.[0]?.finish_reason === "content_filter") {
      throw new Error("Response was filtered. Try again or switch provider in Settings.");
    }

    const raw = data.choices?.[0]?.message?.content?.trim() || "{}";
    return parseGiftsJSON(raw);
  }

  // ── JSON parser ───────────────────────────────────────────────────────────────
  // The AI sometimes wraps its JSON in markdown code fences or adds preamble.
  // We strip those and try multiple extraction strategies before giving up.
  function parseGiftsJSON(raw) {
    // Remove ```json ... ``` fences
    let cleaned = raw
      .replace(/^```(?:json)?\n?/m, "")
      .replace(/\n?```$/m, "")
      .trim();

    // Extract the outermost { ... } object
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return [];

    try {
      const parsed = JSON.parse(match[0]);
      return parsed.gifts || [];
    } catch {
      // Last resort: try to find the gifts array directly
      const arrMatch = cleaned.match(/"gifts"\s*:\s*(\[[\s\S]*?\])/);
      if (arrMatch) {
        try { return JSON.parse(arrMatch[1]); } catch { return []; }
      }
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SIDEBAR VIEWS
  // Each function below completely replaces the sidebar's innerHTML.
  // We never do partial updates — full replacement keeps state simple.
  // ═══════════════════════════════════════════════════════════════════════════

  // Get or create the sidebar element
  function getSidebar() {
    let s = document.getElementById(SIDEBAR_ID);
    if (!s) {
      s = document.createElement("div");
      s.id = SIDEBAR_ID;
      document.body.appendChild(s);
    }
    return s;
  }

  // ── Settings Panel ────────────────────────────────────────────────────────────
  // Shows the provider selector and API key inputs.
  // keyNeeded = true adds a "one tiny step!" nudge message at the top.
  async function showSettingsPanel(keyNeeded = false) {
    const s      = getSidebar();
    const stored = await chrome.storage.sync.get([
      "selectedProvider", "anthropicKey", "openaiKey", "geminiKey"
    ]);
    const selectedProvider = stored.selectedProvider || "claude";

    // Renders one provider tab button
    function providerTabHTML(p) {
      const def    = PROVIDERS[p];
      const active = p === selectedProvider;
      return `<button class="gx-provider-tab ${active ? "gx-provider-tab--active" : ""}" data-provider="${p}">
        <span class="gx-ptab-emoji">${def.emoji}</span>
        <span class="gx-ptab-label">${def.label}</span>
        <span class="gx-ptab-badge">${def.badge}</span>
      </button>`;
    }

    // Renders the key input panel for one provider (hidden unless active)
    function providerPanelHTML(p) {
      const def    = PROVIDERS[p];
      const key    = stored[def.storageKey] || "";
      const hasKey = !!key;
      // Show a masked version of the saved key so the user knows it's there
      const masked = hasKey ? key.slice(0, 6) + "••••••••" + key.slice(-4) : "";
      const active = p === selectedProvider;
      return `<div class="gx-provider-panel ${active ? "gx-provider-panel--active" : ""}" data-panel="${p}">
        <div class="gx-field-group">
          <label class="gx-label">API Key</label>
          <div class="gx-input-row">
            <input
              class="gx-input"
              id="gx-api-key-${p}"
              type="password"
              placeholder="${esc(def.placeholder)}"
              value="${hasKey ? masked : ""}"
              autocomplete="off"
              spellcheck="false"
            />
            <button class="gx-eye-btn" data-eye="${p}" title="Show/hide key">👁</button>
          </div>
          <div class="gx-field-hint">${def.keyHint}</div>
        </div>
        <button class="gx-save-btn" data-save="${p}">
          ${hasKey ? "Update Key" : "Save & Start ✨"}
        </button>
        ${hasKey ? `<button class="gx-remove-btn" data-remove="${p}">Remove key</button>` : ""}
        <div class="gx-save-msg" id="gx-save-msg-${p}"></div>
      </div>`;
    }

    s.innerHTML = `
      <div class="gx-header">
        <div class="gx-title">⚙️ Settings</div>
        <button class="gx-close" id="gx-close-btn">✕</button>
      </div>
      <div class="gx-settings-body">
        <div class="gx-welcome-card">
          <div class="gx-welcome-emoji">🎀</div>
          <div class="gx-welcome-text">
            ${keyNeeded
              ? `<strong>One tiny step!</strong> Choose a provider and add your API key to start uncovering gift ideas 💛`
              : `<strong>You're all set!</strong> Your key is saved and ready to go 🎉`
            }
          </div>
        </div>

        <div class="gx-field-group">
          <label class="gx-label">AI Provider</label>
          <div class="gx-provider-tabs">
            ${Object.keys(PROVIDERS).map(providerTabHTML).join("")}
          </div>
        </div>

        ${Object.keys(PROVIDERS).map(providerPanelHTML).join("")}

        <div class="gx-info-card">
          <div class="gx-info-title">💡 Which provider should I choose?</div>
          <div class="gx-info-body">
            <strong>⚫ GitHub Models (free):</strong> Go to GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic). Click "Generate new token (classic)", enter any note, select <em>no scopes</em>, and generate. Paste that token here.<br><br>
            <strong>🔵 Google Gemini Flash:</strong> Requires a paid Google AI Studio account. Get your key at <a href="https://aistudio.google.com/app/apikey" target="_blank" class="gx-a">aistudio.google.com</a>. Good multilingual support for Arabic and French.<br><br>
            <strong>🟣 Claude Haiku:</strong> Best understanding of Algerian Darija and mixed-language chats. Requires an Anthropic account at <a href="https://console.anthropic.com" target="_blank" class="gx-a">console.anthropic.com</a>.
          </div>
        </div>

        <div class="gx-info-card">
          <div class="gx-info-title">🔒 Privacy</div>
          <div class="gx-info-body">Your API key is stored only in your browser via chrome.storage.sync. It never leaves your device except to call your chosen AI provider directly. No backend, no middleman, no data collection.</div>
        </div>
      </div>`;

    bindClose(s);

    // Provider tab switching — updates active classes and shows the right key panel
    s.querySelectorAll(".gx-provider-tab").forEach(btn => {
      btn.addEventListener("click", async () => {
        const p = btn.getAttribute("data-provider");
        await chrome.storage.sync.set({ selectedProvider: p });
        s.querySelectorAll(".gx-provider-tab").forEach(b =>
          b.classList.toggle("gx-provider-tab--active", b.getAttribute("data-provider") === p));
        s.querySelectorAll(".gx-provider-panel").forEach(panel =>
          panel.classList.toggle("gx-provider-panel--active", panel.getAttribute("data-panel") === p));
      });
    });

    // Eye button toggles password ↔ text so users can verify what they pasted
    s.querySelectorAll("[data-eye]").forEach(btn => {
      btn.addEventListener("click", () => {
        const p   = btn.getAttribute("data-eye");
        const inp = s.querySelector(`#gx-api-key-${p}`);
        if (inp) inp.type = inp.type === "password" ? "text" : "password";
      });
    });

    // Save button: validate, store, show confirmation
    s.querySelectorAll("[data-save]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const p   = btn.getAttribute("data-save");
        const inp = s.querySelector(`#gx-api-key-${p}`);
        const val = inp?.value?.trim();
        // Reject empty input or the masked placeholder (user didn't change anything)
        if (!val || val.includes("••")) {
          showSaveMsg(s, p, "Please enter a valid API key.", "error");
          return;
        }
        await chrome.storage.sync.set({ [PROVIDERS[p].storageKey]: val, selectedProvider: p });
        showSaveMsg(s, p, "✓ Key saved! Click the extension icon to find gifts 🎁", "ok");
      });
    });

    // Remove button: clears the key and re-renders settings
    s.querySelectorAll("[data-remove]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const p = btn.getAttribute("data-remove");
        await chrome.storage.sync.remove(PROVIDERS[p].storageKey);
        showSettingsPanel(); // re-render to remove the "remove" button itself
      });
    });
  }

  // Shows a small status message below the save button
  function showSaveMsg(s, provider, text, type) {
    const el = s.querySelector(`#gx-save-msg-${provider}`);
    if (!el) return;
    el.textContent = text;
    el.className   = "gx-save-msg " + (type === "ok" ? "gx-save-ok" : "gx-save-err");
  }

  // ── Loading screen ────────────────────────────────────────────────────────────
  function showLoading(text) {
    const s = getSidebar();
    s.innerHTML = `
      <div class="gx-header">
        <div class="gx-title">🎁 ShhhGift…</div>
        <button class="gx-close" id="gx-close-btn">✕</button>
      </div>
      <div class="gx-status" id="gx-status">
        <div class="gx-spinner-wrap">
          <div class="gx-spinner"></div>
          <div class="gx-spinner-emoji">🎀</div>
        </div>
        <div class="gx-status-text">${esc(text)}</div>
        <div class="gx-status-sub">Reading the chat with love 💛</div>
      </div>`;
    bindClose(s);
  }

  // ── Error screen ──────────────────────────────────────────────────────────────
  function showError(msg) {
    const s = getSidebar();
    s.innerHTML = `
      <div class="gx-header">
        <div class="gx-title">🎁 ShhhGift</div>
        <button class="gx-close" id="gx-close-btn">✕</button>
      </div>
      <div class="gx-error">
        <div class="gx-error-icon">!</div>
        <div class="gx-error-msg">${esc(msg)}</div>
        <div class="gx-error-hint">Try scrolling up manually first, then click the icon again.</div>
      </div>
      <div class="gx-bottom-bar">
        <button class="gx-refresh" id="gx-refresh-btn">↺ Try again</button>
        <button class="gx-text-link" id="gx-settings-link">⚙ Open Settings</button>
      </div>`;
    bindClose(s);
    bindRefresh(s);
    s.querySelector("#gx-settings-link")?.addEventListener("click", () => showSettingsPanel());
  }

  // ── People picker ─────────────────────────────────────────────────────────────
  // Shown in group chats where multiple senders are detected.
  // Each person gets a coloured avatar card with their message count.
  function showPeoplePicker(people, messagesBySender, daysScrolled, provider, apiKey) {
    const s      = getSidebar();
    const colors  = ["#25D366","#128C7E","#075E54","#34B7F1","#25D366","#128C7E","#075E54","#34B7F1"];
    const accents = ["#e6f9ef","#d4f0e8","#c2e8de","#d9f2fb","#e6f9ef","#d4f0e8","#c2e8de","#d9f2fb"];

    const cards = people.map((name, i) => {
      const initials = name.split(" ").map(w => w[0] || "").join("").toUpperCase().slice(0, 2) || "?";
      const color    = colors[i % colors.length];
      const accent   = accents[i % accents.length];
      const count    = messagesBySender[name].length;
      return `<div class="gx-person" data-name="${esc(name)}" style="--person-accent:${accent}">
        <div class="gx-avatar" style="background:${color}">${initials}</div>
        <div class="gx-person-info">
          <div class="gx-person-name">${esc(name)}</div>
          <div class="gx-person-count">${count} message${count !== 1 ? "s" : ""}</div>
        </div>
        <div class="gx-person-arrow">›</div>
      </div>`;
    }).join("");

    s.innerHTML = `
      <div class="gx-header">
        <div class="gx-title">🎁 Who's the gift for?</div>
        <button class="gx-settings-icon" id="gx-settings-icon" title="Settings">⚙</button>
        <button class="gx-close" id="gx-close-btn">✕</button>
      </div>
      <div class="gx-meta">${people.length} people found in this chat 💚</div>
      <div class="gx-people">${cards}</div>
      <button class="gx-refresh" id="gx-refresh-btn">↺ Scan again</button>`;

    bindClose(s);
    bindRefresh(s);
    s.querySelector("#gx-settings-icon")?.addEventListener("click", () => showSettingsPanel());

    // Clicking a person card kicks off the analysis for that sender
    s.querySelectorAll(".gx-person").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        const name = el.getAttribute("data-name");
        analyse(name, messagesBySender[name], daysScrolled, provider, apiKey);
      }, true);
    });
  }

  // ── Results screen ────────────────────────────────────────────────────────────
  // Shows the AI-generated gift cards. Each card has the idea, category badge,
  // reasoning, the exact quote from the chat, and optional shop links.
  function showResults(person, gifts, msgCount, daysScrolled, provider, apiKey) {
    const s = getSidebar();

    // Visual styling per gift category
    const catColors = {
      experience:   { bg: "#dcfce7", color: "#166534", emoji: "✨" },
      object:       { bg: "#dbeafe", color: "#1e40af", emoji: "🎁" },
      subscription: { bg: "#f3e8ff", color: "#6b21a8", emoji: "📦" },
      food:         { bg: "#ffedd5", color: "#9a3412", emoji: "🍫" },
      other:        { bg: "#f1f5f9", color: "#475569", emoji: "💡" },
    };

    // Only show "buy it" shop links for physical, purchasable items
    const SHOPPABLE = new Set(["object"]);

    const shops = (idea, category) => {
      if (!SHOPPABLE.has(category)) return "";
      const q = encodeURIComponent(idea);
      return `<div class="gx-links">
        <a class="gx-link" href="https://www.aliexpress.com/wholesale?SearchText=${q}" target="_blank">🌍 AliExpress</a>
        <a class="gx-link" href="https://www.instagram.com/explore/search/keyword/?q=${q}" target="_blank">📸 Instagram DZ</a>
      </div>`;
    };

    const cards = gifts.length === 0
      ? `<div class="gx-empty">
          <div class="gx-empty-emoji">🤔</div>
          <div>No clear gift signals found from <strong>${esc(person)}</strong> yet.</div>
          <div class="gx-empty-sub">Try scrolling up manually first to load more history, then scan again!</div>
        </div>`
      : gifts.map(g => {
          const c = catColors[g.category] || catColors.other;
          return `<div class="gx-card">
            <div class="gx-card-top">
              <div class="gx-idea">${esc(g.idea)}</div>
              <span class="gx-cat" style="background:${c.bg};color:${c.color}">${c.emoji} ${esc(g.category)}</span>
            </div>
            <div class="gx-reason">${esc(g.reason)}</div>
            ${g.quote ? `<div class="gx-quote">"${esc(g.quote)}"</div>` : ""}
            ${shops(g.idea, g.category)}
          </div>`;
        }).join("");

    // Show a "‹ back" button only in group chats where the picker was shown first
    const hasMultiplePeople = globalPeople &&
      Object.keys(globalPeople.messagesBySender)
        .filter(n => n !== globalPeople.myName && n !== "Me").length > 1;

    const pDef          = PROVIDERS[provider];
    const providerLabel = pDef ? `${pDef.emoji} ${pDef.label}` : provider;

    s.innerHTML = `
      <div class="gx-header">
        ${hasMultiplePeople ? `<button class="gx-back" id="gx-back-btn">‹</button>` : ""}
        <div class="gx-title">🎁 ${esc(person)}</div>
        <button class="gx-settings-icon" id="gx-settings-icon" title="Settings">⚙</button>
        <button class="gx-close" id="gx-close-btn">✕</button>
      </div>
      <div class="gx-meta">${msgCount} messages · ${gifts.length} idea${gifts.length !== 1 ? "s" : ""} · ${providerLabel}</div>
      <div class="gx-list">${cards}</div>
      <button class="gx-refresh" id="gx-refresh-btn">↺ Scan again</button>`;

    bindClose(s);
    bindRefresh(s);
    s.querySelector("#gx-settings-icon")?.addEventListener("click", () => showSettingsPanel());

    // Back button → return to the people-picker without re-scraping
    if (hasMultiplePeople) {
      s.querySelector("#gx-back-btn")?.addEventListener("click", e => {
        e.stopPropagation();
        const others = Object.keys(globalPeople.messagesBySender)
          .filter(n => n !== globalPeople.myName && n !== "Me");
        showPeoplePicker(others, globalPeople.messagesBySender, globalScrollDays, provider, apiKey);
      }, true);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // UTILITY HELPERS
  // ═══════════════════════════════════════════════════════════════════════════

  // Attach the ✕ close button listener (called after every innerHTML replacement)
  function bindClose(s) {
    s.querySelector("#gx-close-btn")?.addEventListener("click", e => {
      e.stopPropagation(); e.preventDefault(); s.remove();
    }, true);
  }

  // Attach the "↺ Scan again" button — clears state and restarts from scratch
  function bindRefresh(s) {
    s.querySelector("#gx-refresh-btn")?.addEventListener("click", e => {
      e.stopPropagation(); e.preventDefault();
      s.remove();
      globalPeople = null;
      setTimeout(startExtraction, 200);
    }, true);
  }

  // Update just the status text inside the loading spinner (avoids full re-render)
  function updateStatus(text) {
    const el = document.getElementById("gx-status");
    if (el) el.querySelector(".gx-status-text").textContent = text;
  }

  // Safe HTML-escape for any user-controlled or AI-generated strings
  function esc(str) {
    const d = document.createElement("div");
    d.textContent = str || "";
    return d.innerHTML;
  }

  // Simple async sleep utility
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

})();