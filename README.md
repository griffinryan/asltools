# ASL Tools (next-gen)

High-performance, WebGL2-first ASL perception stack inspired by the previous `janietools` prototype. The goal is a clean, measurable pipeline that pairs MediaPipe’s latest tasks with our own PhraseBuilder logic for reliable ASL phrase detection at 60 FPS.

## What we are building
- Ultra-smooth holistic tracking (hands, face, pose) with MediaPipe Tasks and our own WebGL2 renderer.
- Worker-driven inference and filtering (SharedArrayBuffer where available) to keep the main thread free for UI.
- PhraseBuilder that fuses temporal handshapes, mouth/eyebrow cues, and body pose into confident ASL units.
- Extensible vocabulary and dataset hooks (How2Sign, ASL Citizen, custom captures) with reproducible preprocessing.
- Tasteful UI/UX: minimal chrome, clear state, and tooling to debug timing/latency.

## Why this is different
- Lessons from `janietools`: zero-copy shared buffers, Kalman smoothing, adaptive sampling, and GPU-friendly landmark packing will be reused without the legacy noise.
- MediaPipe roadmap aware: modern Tasks (Hand/Pose/Face/Detector) with WebAssembly + WebGL backends, fallbacks for Holistic where it is still stronger.
- Designed for future WebGPU/mesh shaders while shipping a performant WebGL2 baseline.

## Getting started
The implementation plan and milestones live in `docs/ROADMAP.md`. Build scaffolding will land once the first milestone (baseline tracker + renderer shell) is in place.

## Status
Planning in progress. No runtime code checked in yet—this repo tracks the new architecture and roadmap before we port components from `janietools`.
