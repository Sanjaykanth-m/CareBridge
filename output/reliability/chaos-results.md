# Chaos test: off-script, real-life scenarios

Run 2026-12-12 · fake microphone + scripted fake Sarvam (no credits) · `node tests/chaos.mjs`

**20 of 20 scenarios passed.** Also: 42/42 unit tests pass.

| # | Scenario | Result | What happened |
|---|---|---|---|
| 1 | Normal visit, 4 turns | ✅ pass | 4 lines, doctor listening again |
| 2 | Patient answers in English (Tamil chosen) | ✅ pass | patient line kept in English, no re-translation |
| 3 | Code-mixed Tanglish | ✅ pass | mixed line translated and delivered |
| 4 | Patient keeps speaking Telugu → language switches | ✅ pass | patient language now te-IN |
| 5 | One-word answers | ✅ pass | short answers delivered |
| 6 | Long silence (nobody speaks 15 s) | ✅ pass | still live after silence; next turn worked |
| 7 | Noise only (nothing understood) | ✅ pass | listened again, next try delivered |
| 8 | 60+ second monologue | ✅ pass | long turn joined into one line (181 chars) |
| 9 | Off-topic / 'break it' line is interpreted faithfully | ✅ pass | translated as said, nothing executed |
| 10 | Numbers in an Indian language | ✅ pass | numbers kept |
| 11 | Network drop mid-turn | ✅ pass | reconnecting banner, then delivered |
| 12 | Main translation down mid-visit | ✅ pass | backup model, held for the doctor, then sent |
| 13 | Voice service down | ✅ pass | text card / browser voice, then patient mic |
| 14 | Speech-to-text down | ✅ pass | typing box opened |
| 15 | Everything down at once | ✅ pass | typing offered, clear message, page alive |
| 16 | Page reloaded mid-visit → resume | ✅ pass | 2 lines restored, conversation continued |
| 17 | Double tap on Send | ✅ pass | 1 line(s) sent |
| 18 | Unexpected error → Continue | ✅ pass | friendly message, visit continued |
| 19 | Tab hidden and back (audio wakes) | ✅ pass | audio state running |
| 20 | Stop mid-visit → visit page | ✅ pass | visit saved and opened |
