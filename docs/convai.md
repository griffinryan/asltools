# ConvAI Integration (ElevenLabs)

This app streams microphone audio directly to ElevenLabs ConvAI instead of the browser Speech Recognition API. Below is the required configuration and the message framing we send/expect on the websocket.

## Environment
- `VITE_ELEVEN_AGENT_ID` (required): ConvAI agent id.
- `VITE_ELEVEN_API_KEY` (required): ElevenLabs API key with ConvAI access.
- `VITE_ELEVEN_CONVAI_BASE` (optional): Override API base; defaults to `https://api.elevenlabs.io`.

Without these, the UI will run in ASL-only mode and log a warning.

## Connection flow
1) Fetch signed URL: `GET /v1/convai/conversation/get-signed-url?agent_id=...` with `xi-api-key`.
2) Open websocket using the signed URL.
3) Send conversation init:
   - `{"type":"conversation_initiation_client_data","dynamic_variables":{"client":"asltools","platform":"web"}}`
4) Stream audio frames as base64 PCM16:
   - `{"user_audio_chunk":"<base64 pcm16>"}` (no `type` field in the schema)
5) Stop/cleanup closes the socket (no commit/clear messages).

## Events we handle
- Transcripts: `user_transcript` → `user_transcription_event.user_transcript` (treated as final).
- Agent replies: `agent_response` → `agent_response_event.agent_response`.
- Audio: `audio` → `audio_event.audio_base_64` (base64 PCM).
- Ping/pong: respond to `{"type":"ping","ping_event":{"event_id":...}}` with `{"type":"pong","event_id":...}`.
- Errors: `{"type":"error", ...}` surfaces an error state and logs details.

## UI/status cues
- Chat badge shows ConvAI status (connecting/connected/error/idle).
- Transcript history sets a “pending reply” flag when a final transcript arrives; cleared when a reply is received.
- Audio playback is local; avatar prosody/motion sync is minimal (tempo from speakingRate).

## Debugging tips
- Open the browser console: `console.debug('payload', ...)` shows guardrail + transcript + LLM state.
- If no transcripts appear, verify commits are flowing (Network tab → WS frames) and that the agent is configured for PCM 16k input.
- If replies contain `audio_event.audio_base_64`, ensure the output format matches `pcm_16000`; otherwise, change the formats in `convai-session.ts`.
