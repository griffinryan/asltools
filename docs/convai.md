# ConvAI Integration (ElevenLabs)

This app now streams microphone audio directly to ElevenLabs ConvAI instead of the browser Speech Recognition API. Below is the required configuration and the message framing we send/expect on the websocket.

## Environment
- `VITE_ELEVEN_AGENT_ID` (required): ConvAI agent id.
- `VITE_ELEVEN_API_KEY` (required): ElevenLabs API key with ConvAI access.
- `VITE_ELEVEN_CONVAI_BASE` (optional): Override API base; defaults to `https://api.elevenlabs.io`.

Without these, the UI will run in ASL-only mode and log a warning.

## Connection flow
1) Fetch signed URL: `GET /v1/convai/conversation/get-signed-url?agent_id=...` with `xi-api-key`.
2) Open websocket using the signed URL.
3) Send session config (both formats for compatibility):
   - `{"type":"session.update","session":{"agent_id":..., "user_input_audio_format":"pcm_16000","agent_output_audio_format":"pcm_16000","metadata":{"client":"asltools","platform":"web"}}}`
   - Legacy: `{"type":"session_update","session":{...same...}}`
4) Stream audio frames as base64 PCM16:
   - `{"type":"input_audio_buffer.append","audio":"<base64 pcm16>"}`
   - Periodic `{"type":"input_audio_buffer.commit"}` every ~300–600 ms of audio.
5) Stop/cleanup sends a final commit and `input_audio_buffer.clear` before closing the socket.

## Events we handle
- Transcripts: `transcript`/`transcription`/`asr`, plus OpenAI-style `user_transcript` and `tentative_user_transcript` (final vs interim).
- Agent replies: `agent_reply`/`response`/`agent_response` → text + optional emotion/prosody.
- Audio: `audio_base64` or binary PCM frames → played via `PcmPlayer`.
- Ping/pong: respond to `{"type":"ping"}` with `{"type":"pong"}`.
- Errors: `{"type":"error", ...}` surfaces an error state and logs details.

## UI/status cues
- Chat badge shows ConvAI status (connecting/connected/error/idle).
- Transcript history sets a “pending reply” flag when a final transcript arrives; cleared when a reply is received.
- Audio playback is local; avatar prosody/motion sync is minimal (tempo from speakingRate).

## Debugging tips
- Open the browser console: `console.debug('payload', ...)` shows guardrail + transcript + LLM state.
- If no transcripts appear, verify commits are flowing (Network tab → WS frames) and that the agent is configured for PCM 16k input.
- If replies contain `audio_base64`, ensure the output format matches `pcm_16000`; otherwise, change the formats in `convai-session.ts`.
