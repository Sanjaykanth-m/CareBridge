# CareBridge

CareBridge is a clinic conversation prototype for clinicians and patients or caregivers who speak different languages. Both adults take turns on one device, confirm what was heard, and receive a translation. CareBridge builds a conversation summary from confirmed turns.

## Start with Docker

Run this from the repository root:

```sh
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The main screen lets both speakers choose English, Hindi, Tamil, or Kannada. Startup and the practice conversation need no `.env` file, API key, account, or microphone permission. Stop the service with `docker compose down`.

You can also run `npm start` with Node.js 22 or later. There are no npm dependencies to install.

## Try a practice conversation

Click **Try a practice conversation**. The initial scenario is Tamil–English. To follow the example below, select Hindi–English.

1. Keep **Hindi ↔ English** selected and click **Therapist speaks**. Confirm the transcript to see the Hindi translation.
2. Click **Parent speaks**. The fictional transcript has the wrong age. Choose **Edit the age**, then **Yes, confirm**. The translation preserves both the corrected age and the distinction between home and school.
3. Take the next therapist turn. The first attempt at the next parent turn simulates an unclear recording. Retry to complete it.
4. Confirm the final therapist turn and open **Conversation summary**. Check the source links and listen to the read-back in the parent’s language. Approve and download the summary if needed.
5. Try **Tamil ↔ English** for the alternate scenario or choose **End visit** to review the full summary.

Demo dialogue and translations are fictional and scripted. Playback uses key-free local speech once the browser downloads the speech engine.

## Test a live clinic visit

1. Open [http://localhost:3000](http://localhost:3000) in desktop Chrome and select each person’s language. The four available languages are English, Hindi, Tamil, and Kannada. English and Tamil are selected initially.
2. Choose **Set up live visit**, check audio with the spoken instructions, then start once both adults agree. Chrome may download selected language models on the first visit.
3. Tap the microphone icon in the clinician’s card. Use **Pause recording** and **Resume recording** for a break. Tap **Stop recording** to review the transcript or **Cancel recording** to discard the current take. In **Edit**, type or choose **Dictate replacement**. Tap **Stop recording** to put dictation into the text box, then choose **Save edit**. Confirm the transcript to translate it and play it in the listener’s language.
4. Use the patient’s microphone to answer. Check the transcript or **Replay my recording**, correct it if needed, then confirm. Recording and confirmation buttons are in the selected speaker’s language.
5. Choose **End visit** to open the detailed summary of both speakers’ confirmed turns. Use **View source turn** and **Edit turn** to correct a detail. After review, choose **Approve summary**. **Share with patient** prepares the summary in the patient’s selected language, and **Download summary** saves a text file in the clinician’s selected language. Choose **Finish and clear visit** when you are ready to clear the session.

The microphone shows elapsed recording time and the live audio level. CareBridge begins transcription after you tap **Stop recording**. Long turns are processed in parts and shown as one transcript for review.

The Conversation summary tab offers a shorter preview while the visit is underway. The detailed summary uses complete, confirmed turns and their existing translations. Source links open the original turns, including the recorded audio when available.

Try the first visit with fictional details. For example, have the therapist ask where a child uses words, then have the parent describe different behavior at home and at school. Ask both adults to repeat back what they understood. Check whether the translation preserved ages, time spans, and negations.

### Voice connections

The key-free path uses desktop Chrome’s built-in Translator API and a multilingual speech model from Hugging Face. The model downloads on first use. CareBridge then captures microphone audio directly and transcribes it in the browser without sending the recording to an online speech service. Chrome also translates on the device. Choose the spoken instructions for either selected language to check playback. Playback uses local synthetic voices for all four languages, without requiring an installed system voice. CareBridge downloads the [Spellophone eSpeak engine](https://spellophone.spellingcreator.org/guide/browser) and its language files for first use. Translated text stays in the browser during this process. The app reports any audio failure and offers Replay.

CareBridge asks for a new recording if the recognizer repeats a phrase, returns no clear words, or produces an obviously unreliable transcript. A plausible transcript can still be wrong. The speaker checks the words against what they actually said before confirming.

### Natural voices and online recognition

1. Copy `.env.example` to `.env` if needed. Set `ELEVENLABS_API_KEY` locally and restart the server. The key stays on the server. **Before you start** explains when recordings or text may be sent to an online speech service.
2. With only this key, ElevenLabs Scribe v2 transcribes the recording and Eleven v3 speaks the translated text. Translation stays in Chrome. All four CareBridge languages are supported. Browsers that support MP3 streaming start playing the confirmed translation as audio arrives. Replay can reuse the completed clip for the visit.
3. To change the voice, preview a conversational voice in the [ElevenLabs Voice Library](https://elevenlabs.io/docs/eleven-creative/voices/voice-library/), copy its voice ID, and set the matching variable in `.env`. Use `ELEVENLABS_VOICE_ID_TA` for a native Tamil voice or `ELEVENLABS_VOICE_ID_EN` for Indian-accented English. Use `_HI` and `_KN` for Hindi and Kannada. Restart the server after changing voices. The app uses a premade voice unless you configure a different one.
4. Set `SARVAM_API_KEY` if you want Sarvam’s Indian-language transcription and translation. With both keys, Sarvam handles recognition and translation, and ElevenLabs handles playback. With Sarvam alone, Sarvam also generates playback.

Run initial cloud tests with fictional details. Provider handling and retention depend on your account and configuration. The prototype does not transfer health information to cloud services without disclosure in the visit setup.

Use localhost or HTTPS for microphone access. Visit data stays in application memory and is cleared when you end the session. Confirm the meaning with both speakers, and pause for human language assistance if communication remains unclear.

## Startup verification

The GitHub Actions smoke check starts a fresh Docker Compose instance with no key, then verifies that port 3000 serves visit setup, its scripts and styles, and the health check.
