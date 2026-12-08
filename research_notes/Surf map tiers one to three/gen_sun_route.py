#!/usr/bin/env python3
"""Tier-1 surf route down the synth-sun valley: start pad near z 440 -> finish pad at the sun gate (z -1700).

Prints JSON {"route": [entities], "spawn": [x,y,z], "kill": {...}}. patch_sun.mts merges it into the zone
(replacing earlier route entities: group "surf-route").
"""
import json, math, sys

X0 = -3200.0           # valley center line
ANG, HW = 52.0, 12.0
T = math.tan(math.radians(ANG)); RIDGE = HW * T
GROUP = "surf-route"
D0 = 5.0               # rider lateral offset used for spawns

P = dict(
    start_z=440.0, ramp_len=250.0, gap=8.0, ridge_drop=9.0,
    desc=6.0, rise=12.0, boost=19.0, flat_boost=18.0, cp_yaw=40.0, cp_launch=20.0,
    finish_top=66.0, gate_z=-1699.7, n=8,
)
for a in sys.argv[1:]:
    k, v = a.split("="); P[k] = float(v)
n = int(P["n"])

ents = []
def add(e): e.setdefault("group", GROUP); ents.append(e); return e
def r3(v): return [round(c, 3) for c in v]
COLORS = ["#ff2bd6", "#28e7ff", "#ffb020", "#7cff4f", "#a070ff", "#ff5a5a", "#5affc8", "#ffe14d"]

# Ramp base heights: ramps alternate descending / boosted rising; each transfer drops the ridge by ridge_drop.
kinds = ["desc" if i % 2 == 0 else "rise" for i in range(n)]
dy = [-P["desc"] if k == "desc" else P["rise"] for k in kinds]
# last ramp's end base: its ridge must clear the finish pad by 13 m (landing rule)
end_base = P["finish_top"] + 13 - RIDGE
starts = [0.0] * n
b = end_base
for i in reversed(range(n)):
    starts[i] = b - dy[i]
    b = starts[i] + P["ridge_drop"]  # previous ramp's end base
start_top = starts[0] + 3 + RIDGE

z = P["start_z"]
# start pad (stage 1)
pad_len = 24.0
add({"id": "route-start-pad", "type": "box", "position": r3([X0, start_top - 1, z + pad_len / 2]), "size": [40, 2, pad_len], "color": "#1a1030"})
add({"id": "route-cp0-spawn", "type": "checkpointSpawn", "position": r3([X0 + D0, start_top + 0.05, z + 6])})
add({"id": "route-cp0", "type": "checkpoint", "spawn": "route-cp0-spawn", "position": r3([X0, start_top + 2, z + pad_len / 2]), "size": [40, 4, pad_len]})
add({"id": "route-cp0-launch", "name": "Start launch", "type": "accelZone", "position": r3([X0 + D0, start_top - 1, z - 2.5]), "size": [12, 6, 5], "speed": 18, "duration": 0.3})

zr = z + 3  # first ramp starts 3 m behind the pad edge, under the pad
ramps = []
for i in range(n):
    L = P["ramp_len"]
    base = (X0, starts[i], zr)
    rid = f"route-{i + 1}"
    add({"id": rid, "name": f"Route ramp {i + 1} ({kinds[i]})", "type": "surfRamp", "position": r3(base),
         "points": [{"p": [0, 0, 0]}, {"p": r3([0, dy[i], -L])}], "halfWidth": HW, "angle": ANG,
         "shader": "neon", "color": COLORS[i % len(COLORS)]})
    # Boost where riders settle (3..9 m out, upper half of the face). An accel zone never pushes past 2x its speed,
    # so it acts as a speed floor: climbs get 2 x boost, descending ramps 2 x flat_boost (respawned players at 18 m/s
    # are brought up to pace; riders already that fast get nothing).
    sp = P["boost"] if kinds[i] == "rise" else P["flat_boost"]
    add({"id": f"{rid}-boost", "name": f"Ramp {i + 1} {'climb' if kinds[i] == 'rise' else 'pace'} boost", "type": "accelZone",
         "position": r3([X0 + 6, starts[i] + RIDGE - 6 * T + 1 + dy[i] * 40 / L, zr - 40]), "size": [16, 14, 12],
         "speed": sp, "duration": 0.4})
    ramps.append((rid, base, zr - L))
    zr = zr - L - P["gap"]

# Checkpoints every 2 ramps (~15 s): trigger over the transfer gap before ramps 3, 5, 7; spawn on a side pad
# beside the catch ramp's start, launching the player inward onto its +X face.
cps = []
for k, i in enumerate([2, 4, 6]):
    rid, (bx, by, bz), _ = ramps[i]
    ridge = by + RIDGE
    cid = f"route-cp{k + 1}"
    top = ridge + 3
    pad_x = bx + 12 + 2 + 10   # pad from x = +14 to +34 of the ramp line
    fz = bz - 16           # pad's front edge (it runs 20 m back toward +Z)
    add({"id": f"{cid}-pad", "name": f"Checkpoint {k + 1} side platform", "type": "box",
         "position": r3([pad_x, top - 1, fz + 10]), "size": [20, 2, 20], "color": "#1a1030"})
    # spawn 10 m behind the front edge, facing inward by cp_yaw, so the walk leaves the edge at x = +15 and goes
    # straight through the launch zone just past it (in the air: on the pad, friction would eat the push)
    th = math.radians(P["cp_yaw"])
    add({"id": f"{cid}-spawn", "type": "checkpointSpawn", "position": r3([bx + 15 + 10 * math.tan(th), top + 0.05, fz + 10]), "rotation": [0, P["cp_yaw"], 0]})
    add({"id": f"{cid}-launch", "name": f"Checkpoint {k + 1} launch", "type": "accelZone",
         "position": r3([bx + 15 - 3 * math.tan(th), top - 1, fz - 3]), "rotation": [0, P["cp_yaw"], 0], "size": [10, 6, 5], "speed": P["cp_launch"], "duration": 0.3})
    # trigger: the transfer gap riders fly through, plus the side pad
    add({"id": cid, "type": "checkpoint", "spawn": f"{cid}-spawn",
         "position": r3([bx + 10, ridge, bz + P["gap"] / 2]), "size": [60, 30, P["gap"] + 6]})
    cps.append(cid)

# Finish: a frictionless (skate) pad in front of the sun gate; funnel walls steer the slide into the gate, and the
# gate wall blocks the rest of the sun disc (it burns).
_, (lx, ly, lz), lend = ramps[-1]
end_ridge = ly + dy[-1] + RIDGE
ftop = P["finish_top"]
back = lend - 4
front = P["gate_z"] + 0.6
flen = back - front
add({"id": "route-finish-pad", "name": "Finish slide into the sun gate", "type": "box", "surface": "skate",
     "position": r3([X0, ftop - 1, (back + front) / 2]), "size": [40, 2, flen], "color": "#1a1030"})
add({"id": "route-finish", "type": "checkpoint", "spawn": "route-finish-spawn",
     "position": r3([X0, ftop + 4, (back + front) / 2]), "size": [40, 8, flen]})
add({"id": "route-finish-spawn", "type": "checkpointSpawn", "position": r3([X0, ftop + 0.05, front + 25])})
for side in (-1, 1):
    s_ = 'l' if side < 0 else 'r'
    add({"id": f"route-gate-wall-{s_}", "type": "box",
         "position": r3([X0 + side * 12.75, ftop + 7, front + 0.6]), "size": [15.5, 14, 1], "color": "#ff2d7a", "glow": 1.5})
    # funnel: from the pad edge (x = +-20) 45 m out to x = +-3.5, inside the 10 m gate
    fl = 45.0; ax = 20 - 3.5; ang = math.degrees(math.atan2(ax, fl)); ln = math.hypot(ax, fl)
    add({"id": f"route-funnel-{s_}", "type": "box", "position": r3([X0 + side * (3.5 + ax / 2), ftop + 2, front + 1 + fl / 2]),
         "rotation": [0, round(side * ang, 3), 0], "size": [1, 4, round(ln, 3)], "color": "#ff2d7a", "glow": 1.2})
add({"id": "route-gate-lintel", "type": "box", "position": r3([X0, ftop + 11, front + 0.6]), "size": [10, 6, 1], "color": "#ff2d7a", "glow": 1.5})

out = {
    "route": ents,
    "spawn": r3([X0 + D0, start_top + 0.05, P["start_z"] + 6]),
    "kill": {"position": [X0, -85, 0], "size": [380, 3640]},
    "info": {"start_top": round(start_top, 2), "starts": [round(s, 2) for s in starts], "end_ridge": round(end_ridge, 2),
             "finish_len": round(flen, 1), "ramp_z": [[r[0], round(r[1][2], 1), round(r[2], 1)] for r in ramps], "cps": cps},
}
json.dump(out, sys.stdout, separators=(",", ":"))
