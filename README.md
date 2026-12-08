# CareBridge

CareBridge is a clinic conversation prototype for clinicians and patients or caregivers who speak different languages. Both adults take turns on one device, confirm what was heard, and receive a translation. CareBridge builds a conversation summary from confirmed turns.

See the [CareBridge project handoff](output/CareBridge-Handoff.md) for the hackathon context, architecture, provider configuration, and deployment details.

## Start with Docker

Run this from the repository root:

```sh
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The main screen lets both speakers choose English, Hindi, Tamil, or Kannada and set up a live visit. Startup needs no `.env` file, API key, account, or microphone permission. Stop the service with `docker compose down`.

You can also run `npm start` with Node.js 22 or later. There are no npm dependencies to install.

## Test a live clinic visit

1. Open [http://localhost:3000](http://localhost:3000) in desktop Chrome and select each person’s language. The four available languages are English, Hindi, Tamil, and Kannada. English and Tamil are selected initially.
2. Choose **Set up live visit**, check audio with the spoken instructions, then start once both adults agree. Chrome may download selected language models on the first visit.
3. Tap the microphone icon in the clinician’s card. Use **Pause recording** and **Resume recording** for a break. Tap **Stop recording** to review the transcript or **Cancel recording** to discard the current take. In **Edit**, type or choose **Dictate replacement**. Tap **Stop recording** to put dictation into the text box, then choose **Save edit**. Confirm the transcript to translate it and play it in the listener’s language.
4. Use the patient’s microphone to answer. Check the transcript or **Replay my recording**, correct it if needed, then confirm. Recording and confirmation buttons are in the selected speaker’s language.
5. Choose **End visit** to open the visit summary. Use a numbered **Turn** link to see its source in **Transcript**, then choose **Edit turn** to correct a detail. After review, choose **Approve summary**. **Share with patient** prepares the summary in the patient’s selected language, and **Download summary** saves a text file in the clinician’s selected language. Choose **Finish and clear visit** when you are ready to clear the session.

The microphone shows elapsed recording time and the live audio level. CareBridge begins transcription after you tap **Stop recording**. Long turns are processed in parts and shown as one transcript for review.

The **Summary** tab offers a shorter preview during the visit. Ending the visit groups confirmed statements into concerns, background, daily life, guidance, questions, and follow-up where discussed. The **Transcript** tab shows the exact confirmed text in each speaker’s language in conversation order, with expandable translations and recordings when available.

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

## Host live visits on phones

Create a [Render web service](https://render.com/docs/web-services) from your GitHub repository using the Docker runtime, the root `Dockerfile`, and a `/health` health check. The Free plan provides an HTTPS address and may take about a minute to wake after inactivity.

In the service’s Environment settings, add `SARVAM_API_KEY` to enable speech recognition, translation and spoken replies on mobile browsers. Add `ELEVENLABS_API_KEY` if you want ElevenLabs to speak the translations. Keep these values in the hosting dashboard and set provider usage limits before sharing a public demo. The hosting and voice-provider plans have separate limits.

Use localhost or HTTPS for microphone access. Visit data stays in application memory and is cleared when you end the session. Confirm the meaning with both speakers, and pause for human language assistance if communication remains unclear.

## Startup verification

The GitHub Actions smoke check starts a fresh Docker Compose instance with no key, then verifies that port 3000 serves visit setup, its scripts and styles, and the health check.
