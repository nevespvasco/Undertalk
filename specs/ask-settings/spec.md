# Spec: Change settings by asking

- Status: in progress
- Owner:
- Related: docs/adr/0030-settings-from-chat.md, `src/core/chat-settings.js`, `POST /api/chat` (`src/server/http.js`), `ui/views/chat.js`, `docs/access.md`

## Goal

In Ask (Insights or the Ask page) the person can say "turn on Translate meetings", "dark mode" or "ativar o assistente" and the setting changes, with a way back. What is too big or too sensitive for a sentence is not changed: the reply says where in Settings to do it, with a link.

## Done when

- [x] A sentence that starts like an instruction ("enable", "turn off", "use", "set … to", "ativar", "desativar", "mudar para"; "please", "can you", "pode" before it are fine) and names a setting in `CATALOGUE` is answered on this computer, without the AI, and the setting changes through `Settings.update` (so validation and an organisation's policy lock still apply).
- [x] The reply says what changed and where it lives (Settings → group → section), shows an **Undo** (restores the previous value with `PUT /api/settings`) and an **Open setting** link (`#/settings/<section>?find=<label>`). The change is also kept in the conversation (`sources` of the reply, kind `setting`; no migration).
- [x] A "how do I …" question about a setting only answers with its path and changes nothing.
- [x] Settings that send what they work on to an AI server (translation, the assistant, automatic notes…) are turned on only while the AI server is on this computer (`isThisComputer`); otherwise the reply says why and gives the path. Turning one off is always allowed.
- [x] Never changed from chat, only pointed to: the AI model and every key, anything that lets content leave this computer by itself, recording consent, voice prints, backups and retention, web search and embeddings, shortcuts, model choices and downloads, MCP, and the places that are not settings (Integrations, Folders & vaults, Access & privacy, Rules). Access grants are not settings and are never reachable from here.
- [x] A name that two settings share asks which one; a prerequisite that is missing is said ("no language is chosen yet": the path to Languages).
- [x] A sentence about content ("what did we decide about translation?") is never taken for an instruction, and the matcher needs the setting's name to be most of the sentence (a long sentence that merely contains a word does nothing).
- [x] When the local matcher finds nothing but the sentence still looks like a request (a short on/off instruction), the AI is asked to pick from the list of changeable settings. It is given only that sentence and the list, never meetings, mail or chat; its pick is checked against the catalogue again, so an unknown key or value does nothing.
- [x] Only the person's own words are read as the request. A meeting's own Chat never changes settings.
- [x] English and Portuguese phrasings.

## Out of scope

- Changing keys, models, connectors or access from chat (a sentence cannot show what a page shows).
- Native tool calling: the AI path has none (`src/llm/client.js`; subscription CLIs run with tools off).
- Answering "is X on?" (it goes to the normal answer).

## Constraints

- Privacy / access: the request is read before anything is sent to the model; the fallback prompt carries only the sentence. Turns answered here are marked local (`remote: false`) so a remote AI server never gets them as history.
- Platforms: none per OS.

## Test plan

- Automated: `test/chat-settings.test.js` (phrasings, content questions, tiers, policy lock, the AI pick and its checks), `test/server.test.js` ("Ask changes a safe setting…", "Ask does not turn on…"), `test/ui-browser.test.js` ("Ask AI: …" applies and undoes in the page).
- Manual (UI): Ask → "turn on the teleprompter" → Undo; "enable Translate meetings" (note the Languages hint); "connect Google"; "use OpenAI as my AI" (only pointed to).
