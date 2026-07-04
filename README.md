# Realtime Vision Tools

Realtime MediaPipe tracking with a shared HUD, avatar preview, and OpenAI Realtime audio conversation. This branch focuses on clean tracking + rendering and leaves ASL recognition work to a separate branch.

## What works today
- GPU-backed MediaPipe Tasks tracker (hands, face, pose) with SharedArrayBuffer packing and a WebGL2 renderer/HUD running at interactive rates.
- Motion estimator from pose world landmarks plus affect snapshots from the tracker.
- Low-cadence MediaPipe Object Detector with live bounding boxes over the webcam view.
- OpenAI Realtime websocket mic bridge for two-way speech (PCM16 streaming + transcripts) and LLM response UI.
- Persona-driven replies with function-calling: the model reports its own emotion/prosody/gesture state each turn via a `express_state` tool call, which drives the avatar directly (see below).
- Avatar preview renderer with animation hooks ready for conversational cues: blinking, facial expressions, amplitude-based lip-sync, and a gesture vocabulary (wave/shrug/point/open-hands/twirl/hip-pop).

## System architecture
- Entry shell: `index.html` → `src/main.ts` → `src/core/app.ts` wires tracker, renderer, HUD, motion estimator, status UI, realtime session, and avatar renderer.
- Tracking: `src/tracking/mediapipe-tasks-tracker.ts` runs MediaPipe Tasks on the GPU, writes landmarks to `LandmarkBuffer` (SAB when available), and exposes presence/affect snapshots.
- Rendering: `src/rendering/renderer.ts` draws pose/hand/face points + connections; `src/rendering/hud.ts` shows FPS, frame time, landmark counts, SAB availability, and tracker state.
- Object detection: `src/vision/object-detector.ts` runs a throttled MediaPipe Object Detector; `src/vision/object-overlay.ts` draws live bounding boxes and labels.
- Conversation: `src/core/conversation/realtime-session.ts` streams microphone audio to OpenAI Realtime, sends the avatar's persona/instructions on session.update, and handles transcripts + replies. It registers an `express_state` function-calling tool so the model reports emotion/prosody/gesture state alongside every spoken reply (see `AVATAR_EXPRESSION_TOOL_NAME`/`DEFAULT_PERSONA_INSTRUCTIONS` in that file).
- Motion: `src/core/motion.ts` derives head/torso orientation and motion energy from pose world landmarks.
- Avatar: `src/rendering/avatar-three.ts` + animation director/engine provide a preview surface for conversational cues.

Data path (simplified):
Camera → MediaPipe Tasks → `LandmarkBuffer` (SAB) → {WebGL HUD, motion estimator} → status UI + payload logging → realtime session.

## Run locally
- Install deps: `npm install`
- Dev server: `npm run dev` (Vite, hot reload)
- Typecheck/build: `npm run build`
- Preview build: `npm run preview`

Enable COOP/COEP headers (or equivalent `<meta>` during local dev) to unlock SharedArrayBuffer; see `src/lib/coop-coep.ts`.

## Realtime audio config
- `VITE_OPENAI_API_KEY` (required): OpenAI API key with Realtime access.
- `VITE_OPENAI_REALTIME_MODEL` (optional): defaults to `gpt-realtime`.
- `VITE_OPENAI_REALTIME_VOICE` (optional): defaults to `shimmer`.
- `VITE_OPENAI_REALTIME_URL` (optional): full websocket URL override for the Realtime endpoint.
- `VITE_OPENAI_REALTIME_INSTRUCTIONS` (optional): override the avatar's persona/system instructions; defaults to a warm, expressive companion persona defined in `realtime-session.ts`.

## Training pipeline
Legacy ASL training/export assets remain under `model/` for now, but they are not wired into the current app flow.

## Working with the app
- Use the UI `Start/Stop` controls to toggle tracking and realtime audio; the HUD shows perf + SAB status.
- Perception payloads (presence, affect, motion, transcript, LLM state) are logged to `console.debug` for downstream API or avatar integration.

## Next steps
We’re ready to build upward: visual recognition beyond landmarks (objects/scene), avatar/animation targets, recording/replay + perf harnesses, and a richer OpenAI context bridge. See `docs/ROADMAP.md` for the forward plan.
