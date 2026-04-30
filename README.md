# 🎁 ShhhGift — WhatsApp Gift Idea Finder

> *"Your friend already told you what they want, You just missed it."*

ShhhGift is a Chrome extension that opens a sidebar on WhatsApp Web, scrolls through your conversation history, and uses AI to extract gift ideas hidden in casual messages; complaints, admiration, wishful thinking, new hobbies, and all those little hints people drop without realising it.

Works especially well with Algerian Darija, French, Arabizi, and any mix of the three.

---

## ✨ What it does

- 🔍 **Scrolls back** through the chat to load as much history as possible
- 📖 **Reads every message** from the person you want to gift
- 🧠 **Sends it to an AI** that understands Darija, Arabizi numbers (3=ع, 7=ح…), and French
- 🎁 **Returns specific, buyable gift ideas** with the exact quote that inspired each one
- 🛍 **Links to AliExpress and Instagram** for each physical gift so you can buy immediately
- 👥 **Works in group chats too** pick which person you're shopping for

---

## 🚀 Installation (3 minutes)

### Step 1 — Download the extension files

Download or clone this repo as a ZIP and extract it somewhere on your computer.

### Step 2 — Load it into Chrome

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top-right corner)
3. Click **"Load unpacked"**
4. Select the folder you just extracted

You should now see **ShhhGift** in your extensions list with the gift box icon 🎁

### Step 3 — Pin it (optional but handy)

Click the puzzle piece icon in your Chrome toolbar → find ShhhGift → click the pin 📌

---

## 🔑 Getting an API key (pick one)

ShhhGift calls an AI to analyse the conversation. You need one API key from one of these three providers. **GitHub Models is free , you can start there.**

---

### ⚫ GitHub Models

1. Go to [github.com](https://github.com) and sign in (or create a free account)
2. Click your profile photo → **Settings**
3. Scroll down to **Developer settings** (bottom of the left sidebar)
4. Click **Personal access tokens** → **Tokens (classic)**
5. Click **"Generate new token (classic)"**
6. Enter any name (e.g. "ShhhGift")
7. Click **"Generate token"**
8. Copy the token (starts with `github_pat_...`) , you won't see it again!
9. Open WhatsApp Web → click the ShhhGift icon → **Settings** → paste your token under **GitHub Models**

Done. GPT-4o-mini for free. No credit card. No cost.

---

### 🔵 Google Gemini Flash

Has a free quota but billing enablement may be required depending on your Google account.

1. Go to [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)
2. Sign in with your Google account
3. Click **"Create API key"**
4. Copy the key (starts with `AIza...`)
5. Paste it in ShhhGift Settings under **Google Gemini Flash**

---

### 🟣 Claude (Anthropic) , paid, best Darija quality

If you use this extension a lot and want the most accurate results with Algerian Darija, Claude Haiku is worth it. Very cheap per request.

1. Go to [console.anthropic.com/account/keys](https://console.anthropic.com/account/keys)
2. Create an account and add a small credit balance
3. Generate an API key (starts with `sk-ant-api03-...`)
4. Paste it in ShhhGift Settings under **Claude (Anthropic)**

---

## 🕹 How to use it

1. Open **WhatsApp Web** ([web.whatsapp.com](https://web.whatsapp.com))
2. Open the chat of the person you want to find a gift for
3. Click the **ShhhGift icon** 🎁 in your Chrome toolbar
4. Watch it scroll back through the conversation automatically
5. See the gift ideas appear in the sidebar, each with:
   - 💡 The specific gift idea
   - 📝 The exact quote that gave it away
   - 🧾 A one-sentence explanation of why this gift
   - 🛍 Direct shopping links for physical gifts

**Group chat?** It'll ask you to pick which person first.

**Not enough ideas?** Scroll up manually in the chat to load older messages, then click **"↺ Scan again"**.

---


## 🔒 Privacy

- Your API key is stored **only in your own browser** via `chrome.storage.sync`
- Chat messages go **directly from your browser to the AI provider** — no backend server
- Nothing is logged, stored, or shared by ShhhGift itself
- The AI provider receives what you send them, subject to their own privacy policies

---

## 🧠 How the AI understands Algerian Darija

Algerians write in a unique mix of Arabic Darija, French, and Arabizi (Latin letters + numbers):

| Number | Arabic letter | Example |
|--------|--------------|---------|
| 3      | ع (ain)      | `3andi` = عندي = "I have" |
| 7      | ح (ha)       | `7alek` = حالك = "how are you" |
| 9      | ق (qaf)      | `9albi` = قلبي = "my heart" |
| 5      | خ (kha)      | `5rajt` = خرجت = "I left" |

The AI is instructed to decode all of this before analysing messages. It looks for gift signals like `bghit` (I want), `ma3ndish` (I don't have), `3ajebni` (I love it), and physical complaints like `dher kayweani` (my back hurts) — and completely ignores fillers like `inchallah`, `hamdellah`, `hhhhh`, and `labas`.

---

## 🤝 Want to collaborate or improve this?

This extension was built with love and a lot of WhatsApp scrolling. If you have ideas to make it better , contributions are very welcome!

**Ways to contribute:**
- 🐛 **Found a bug?** Open an issue with the error message and what you were doing
- 💡 **Feature idea?** Describe it clearly , especially if it's language or culture-specific
- 🔧 **Want to add code?** Fork the repo, make your changes in a branch, and open a pull request
- 🌍 **Add another dialect or language?** The `SYSTEM_PROMPT` inside `content.js` is clearly documented — start there
- 🛍 **Better local shopping links?** Ouedkniss integration, Jumia, or other regional marketplaces would be a great addition

If you improve Darija detection, scraping reliability, or add smarter prompting , that's especially appreciated.

---

## 📄 License

MIT — do whatever you want with it, just don't sell it as your own.

---

*Made with 💚 for the people who care enough to find the perfect gift.*