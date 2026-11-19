# OpenGame Jam #1 entry

Third-person arcade shooter (Quake-style movement + CS-style surfing) in a neon digital mind-world. Solo jam
entry. Deadline: **Dec 18, 2026, 11:59 pm PT**.

- Design: [docs/design.md](docs/design.md)
- Tech plan: [docs/tech.md](docs/tech.md)
- Schedule & cut list: [docs/schedule.md](docs/schedule.md)

## Rules for agents
- **Never deploy or publish to OpenGame without explicit approval from the user** (jam rule).
- Pin three.js to **r184** (required by the particle-fluids library). Write custom shaders in **TSL**, not GLSL.
- Player movement is a kinematic custom controller (Quake pmove), never a Box3D rigid body.
- All third-party code and assets must be licensed for browser distribution. Record them in `THIRD_PARTY_NOTICES.md`.
- Performance is a judging criterion: ≥45 fps median at 1080p, <50 MB before first playable frame, first frame <30 s.
- Commit often with clear messages. Git history is our evidence that the game was made during the jam.
