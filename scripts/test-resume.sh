#!/usr/bin/env bash
# M1 acceptance: interrupt a run at several points (clean stops and a SIGKILL
# mid-recording), resume with the same run id, and check that finished scenes
# are not redone (their files keep the same mtime).
# Usage: scripts/test-resume.sh <run-id> [fixture-dir]
set -u
RUN_ID=${1:?run id}
FIXTURE=${2:-fixtures/badmintongpt}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUN_DIR="$ROOT/.demopilot/$RUN_ID"
DP="$ROOT/bin/demopilot.mjs"
cd "$ROOT"

# mtime with nanoseconds
mt() { stat -c %.9Y "$1" 2>/dev/null || echo missing; }
fail=0
check_same() { # label file before
  local now; now=$(mt "$2")
  if [ "$now" == "$3" ]; then echo "PASS $1 unchanged"; else echo "FAIL $1 changed ($3 -> $now)"; fail=1; fi
}

echo "== 1. stop after narration of s02"
"$DP" run "$FIXTURE" --run-id "$RUN_ID" --stop-after narration:s02 >/dev/null; echo "exit $?"
N1=$(mt "$RUN_DIR/scenes/s01/narration.mp3"); N2=$(mt "$RUN_DIR/scenes/s02/narration.mp3")
[ -e "$RUN_DIR/scenes/s03/narration.mp3" ] && { echo "FAIL s03 narration should not exist yet"; fail=1; } || echo "PASS s03 narration not started"

echo "== 2. resume, stop after recording s01"
"$DP" run "$FIXTURE" --run-id "$RUN_ID" --stop-after record:s01 >/dev/null; echo "exit $?"
check_same "s01 narration" "$RUN_DIR/scenes/s01/narration.mp3" "$N1"
check_same "s02 narration" "$RUN_DIR/scenes/s02/narration.mp3" "$N2"
R1=$(mt "$RUN_DIR/scenes/s01/recording.mp4")

echo "== 3. resume, SIGKILL while recording s02"
# Own process group, so the whole tree (launcher, tsx, node, browser) can be killed.
setsid "$DP" run "$FIXTURE" --run-id "$RUN_ID" > "$RUN_DIR/kill-test.out" 2>&1 &
PID=$!
for _ in $(seq 1 120); do
  grep -q "s02: recording (attempt 1)" "$RUN_DIR/run.log" 2>/dev/null && break
  sleep 1
done
sleep 6
kill -9 -- "-$PID" 2>/dev/null
wait $PID 2>/dev/null
sleep 2
python3 -c "import json;s=json.load(open('$RUN_DIR/state.json'));print('record step:',s['steps']['record']['status'],'| s02 recording:', 'recording' in s['scenes']['s02'])"

echo "== 4. resume, stop after draft"
"$DP" run "$FIXTURE" --run-id "$RUN_ID" --stop-after draft >/dev/null; echo "exit $?"
check_same "s01 recording" "$RUN_DIR/scenes/s01/recording.mp4" "$R1"
R2=$(mt "$RUN_DIR/scenes/s02/recording.mp4"); R3=$(mt "$RUN_DIR/scenes/s03/recording.mp4")
D=$(mt "$RUN_DIR/out/draft.mp4")

echo "== 5. resume to the end"
"$DP" run "$FIXTURE" --run-id "$RUN_ID" --export out/m1 >/dev/null; echo "exit $?"
check_same "s01 recording" "$RUN_DIR/scenes/s01/recording.mp4" "$R1"
check_same "s02 recording" "$RUN_DIR/scenes/s02/recording.mp4" "$R2"
check_same "s03 recording" "$RUN_DIR/scenes/s03/recording.mp4" "$R3"
check_same "draft" "$RUN_DIR/out/draft.mp4" "$D"
[ -s "$RUN_DIR/out/final.mp4" ] && echo "PASS final.mp4 exists" || { echo "FAIL final.mp4 missing"; fail=1; }
grep -c "already done, skipping" "$RUN_DIR/run.log" | sed 's/^/skipped-step log lines: /'
grep -E "cached" "$RUN_DIR/run.log" | sed 's/^/  /'
[ $fail -eq 0 ] && echo "RESUME TEST: PASS" || echo "RESUME TEST: FAIL"
exit $fail
